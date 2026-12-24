/**
 * What a running component reaches through its host, as use cases: its secrets, the members, a
 * permission check, notifications, realtime pushes, audit entries and its background jobs. The
 * runtime adapter turns these into the promise API of `@audit/component-sdk/server`.
 */
import { type Actor, CurrentActor } from "@audit/domain/actor"
import type { ComponentId } from "@audit/domain/components/manifest"
import { ValidationError } from "@audit/domain/errors"
import { EntityId, UserId } from "@audit/domain/ids"
import { isResourceAction } from "@audit/domain/permissions"
import type { WorkspaceRole } from "@audit/domain/roles"
import { Effect, Redacted, Schema } from "effect"
import { Authz } from "../authz.ts"
import * as Command from "../command.ts"
import { IdentityReads } from "../identity/ports.ts"
import { recipientLocale } from "../notifications/locale.ts"
import { notifyComponent } from "../notifications/notify.ts"
import { EventBus } from "../shared/event-bus.ts"
import { defineJob } from "../shared/jobs.ts"
import { Secrets } from "../shared/secrets.ts"
import { record, writeTrail } from "../trail.ts"
import { ComponentStore } from "./ports.ts"

/**
 * Every component's jobs share one queue; the payload names the component, its job and the data.
 * A job of a component that is not running is put back for later, never failed.
 */
export const componentJob = defineJob(
  "component.job",
  Schema.Struct({ component: Schema.String, job: Schema.String, data: Schema.Unknown }),
)

/** The schedule key of a component's job: schedules are per component and job. */
export const componentScheduleKey = (id: ComponentId, job: string) => `${id}/${job}`

/** The sealing purpose of a component's secrets: one key per component. */
export const componentSecretPurpose = (id: ComponentId) => `component:${id}`

const SECRET_NAME = /^[A-Za-z0-9._:-]{1,200}$/
const MAX_SECRET_BYTES = 64 * 1024

const invalid = (message: string) => new ValidationError({ message })

const checkSecretName = (name: string) =>
  SECRET_NAME.test(name)
    ? Effect.void
    : Effect.fail(invalid("A secret name is 1 to 200 letters, digits, '.', '_', ':' or '-'"))

export const readSecret = (id: ComponentId, name: string) =>
  Effect.gen(function* () {
    yield* checkSecretName(name)
    const store = yield* ComponentStore
    const sealed = yield* store.findSecret(id, name)
    if (sealed === undefined) return null
    const secrets = yield* Secrets
    return Redacted.value(yield* secrets.open(componentSecretPurpose(id), sealed))
  })

export const writeSecret = (id: ComponentId, name: string, value: string) =>
  Effect.gen(function* () {
    yield* checkSecretName(name)
    if (new TextEncoder().encode(value).length > MAX_SECRET_BYTES) {
      return yield* invalid("A secret is at most 64 KB")
    }
    const store = yield* ComponentStore
    const secrets = yield* Secrets
    yield* store.saveSecret(id, name, yield* secrets.seal(componentSecretPurpose(id), value))
  })

export const removeSecret = (id: ComponentId, name: string) =>
  Effect.gen(function* () {
    yield* checkSecretName(name)
    const store = yield* ComponentStore
    yield* store.deleteSecret(id, name)
  })

export interface ComponentMember {
  readonly id: UserId
  readonly name: string
  readonly email: string
  readonly role: WorkspaceRole
  readonly locale: string
}

/** An active member by id, or `null` (unknown, deactivated, or not an id at all). */
export const findMember = (userId: string) =>
  Effect.gen(function* () {
    if (!Schema.is(UserId)(userId)) return null
    const authz = yield* Authz
    const role = yield* authz.workspaceRole(userId)
    if (role === null) return null
    const account = yield* (yield* IdentityReads).findAccount(userId)
    if (account === undefined) return null
    return {
      id: userId,
      name: account.displayName,
      email: account.email,
      role,
      locale: yield* recipientLocale(userId),
    } satisfies ComponentMember
  })

/** Whether an active member may do `action` (such as `doc.read`) on an entity. */
export const memberCan = (userId: string, action: string, entityId: string) =>
  Effect.gen(function* () {
    if (!isResourceAction(action)) return yield* invalid(`Unknown action: ${action}`)
    if (!Schema.is(UserId)(userId) || !Schema.is(EntityId)(entityId)) return false
    const authz = yield* Authz
    const role = yield* authz.workspaceRole(userId)
    if (role === null) return false
    return yield* authz
      .can(action, entityId)
      .pipe(Effect.provideService(CurrentActor, { _tag: "user", userId, role }))
  })

const componentActor = (id: ComponentId): Actor => ({ _tag: "system", reason: `component:${id}` })

export interface ComponentNotification {
  readonly userId: string
  readonly title: string
  readonly body: string | null
  readonly path: string
  readonly groupKey: string
}

/** A notification from a component to one member, through the usual inbox, push and email. */
export const sendComponentNotification = (id: ComponentId, notification: ComponentNotification) =>
  Effect.gen(function* () {
    const { userId, title, body, path, groupKey } = notification
    if (!Schema.is(UserId)(userId)) return yield* invalid("userId is not a member id")
    if (title.trim().length === 0 || title.length > 200) {
      return yield* invalid("A notification title is 1 to 200 characters")
    }
    if (body !== null && body.length > 2000)
      return yield* invalid("A notification body is at most 2000 characters")
    if (!/^\/[^\s]{0,499}$/.test(path))
      return yield* invalid("A notification path starts with / and has no spaces")
    if (groupKey.length > 200) return yield* invalid("A group key is at most 200 characters")
    yield* Command.make("component.notify", {
      input: Schema.Struct({}),
      output: Schema.Void,
      idempotent: false,
      authorize: () => Effect.void,
      run: () =>
        Effect.gen(function* () {
          const sent = yield* notifyComponent({
            componentId: id,
            userId,
            title,
            body,
            path,
            groupKey,
          })
          yield* record({ action: "component.notify", details: { componentId: id, userId, sent } })
        }),
    }).execute({})
  }).pipe(Effect.provideService(CurrentActor, componentActor(id)))

const MAX_REALTIME_BYTES = 8 * 1024

/** Tells one member's open tabs that `topic` changed; only that member receives it. */
export const publishComponentRealtime = (
  id: ComponentId,
  userId: string,
  topic: string,
  data: unknown,
) =>
  Effect.gen(function* () {
    if (!Schema.is(UserId)(userId)) return yield* invalid("userId is not a member id")
    if (!/^[A-Za-z0-9._:/-]{1,200}$/.test(topic)) {
      return yield* invalid("A topic is 1 to 200 letters, digits, '.', '_', ':', '/' or '-'")
    }
    const json = data === undefined ? "null" : JSON.stringify(data)
    if (json === undefined || new TextEncoder().encode(json).length > MAX_REALTIME_BYTES) {
      return yield* invalid("Realtime data is JSON of at most 8 KB")
    }
    const bus = yield* EventBus
    yield* bus.publish([
      {
        _tag: "ComponentRealtime",
        userId,
        componentId: id,
        topic,
        data: JSON.parse(json) as unknown,
        entityId: null,
        projectId: null,
        actorId: null,
        version: null,
      },
    ])
  })

/** An audit entry `component.<id>.<action>`, as the member who did it or as the component. */
export const recordComponentTrail = (
  id: ComponentId,
  entry: {
    readonly action: string
    readonly userId: string | null
    readonly details: Readonly<Record<string, unknown>>
  },
) =>
  Effect.gen(function* () {
    if (!/^[a-z0-9_.-]{1,64}$/.test(entry.action)) {
      return yield* invalid("An action is 1 to 64 lowercase letters, digits, '.', '_' or '-'")
    }
    const authz = yield* Authz
    const userId = entry.userId !== null && Schema.is(UserId)(entry.userId) ? entry.userId : null
    const role = userId === null ? null : yield* authz.workspaceRole(userId)
    const actor: Actor =
      userId === null || role === null ? componentActor(id) : { _tag: "user", userId, role }
    yield* writeTrail({
      action: `component.${id}.${entry.action}`,
      details: { ...entry.details, componentId: id },
    }).pipe(Effect.provideService(CurrentActor, actor))
  })
