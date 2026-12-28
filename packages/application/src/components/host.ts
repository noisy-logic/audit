/**
 * What a running component reaches through its host, as use cases: its secrets, the members, a
 * permission check, notifications, realtime pushes, audit entries and its background jobs. The
 * runtime adapter turns these into the promise API of `@audit/component-sdk/server`.
 */
import { type Actor, CurrentActor } from "@audit/domain/actor"
import type { ComponentId } from "@audit/domain/components/manifest"
import { externalKey, parseExternalKey } from "@audit/domain/components/links"
import { componentMayRun } from "@audit/domain/components/acting"
import { Forbidden, ValidationError } from "@audit/domain/errors"
import {
  notificationProblem,
  realtimeDataProblem,
  secretNameProblem,
  secretValueProblem,
  topicProblem,
  emailVisible,
  seesAllEmails,
  trailActionProblem,
  userSearchProblem,
} from "@audit/domain/components/host-rules"
import { Locale } from "@audit/domain/identity/schema"
import { BareNotificationKind, ComponentNotificationKind } from "@audit/domain/notifications/schema"
import { EntityId, UserId } from "@audit/domain/ids"
import { isResourceAction, minimumRole, type Permission } from "@audit/domain/permissions"
import { roleAtLeast, type WorkspaceRole } from "@audit/domain/roles"
import { Effect, Redacted, Schema } from "effect"
import { Authz } from "../authz.ts"
import * as Command from "../command.ts"
import { IdentityReads } from "../identity/ports.ts"
import { recipientLocale, workspaceLocale } from "../notifications/locale.ts"
import { notifyComponent, notifyComponentKind } from "../notifications/notify.ts"
import { EventBus } from "../shared/event-bus.ts"
import { defineJob } from "../shared/jobs.ts"
import { Secrets } from "../shared/secrets.ts"
import { record, writeTrail } from "../trail.ts"
import { ComponentData, ComponentStore, type SecretSlot } from "./ports.ts"

/**
 * Every component's jobs share one queue; the payload names the component, its job and the data.
 * A job of a component that is not running is put back for later (`parked`), never failed; a
 * scheduled run (`scheduled`) is dropped instead, since the schedule sends the next one.
 */
export const componentJob = defineJob(
  "component.job",
  Schema.Struct({
    component: Schema.String,
    job: Schema.String,
    data: Schema.Unknown,
    scheduled: Schema.optionalKey(Schema.Boolean),
    parked: Schema.optionalKey(Schema.Boolean),
  }),
  // Components talk to other servers: a short outage should not cost a job.
  { retryLimit: 5, retryDelaySeconds: 30, retryDelayMaxSeconds: 600 },
  // A job whose server died goes on elsewhere within seconds (the runtime reclaims it).
  10,
)

/** The schedule key of a component's job: schedules are per component and job. */
export const componentScheduleKey = (id: ComponentId, job: string) => `${id}/${job}`

/**
 * The sealing purpose of a secret: one key per component, and per person for theirs, so a sealed
 * value moved to another person's row (or another component's) does not open.
 */
export const componentSecretPurpose = (slot: Omit<SecretSlot, "name">) =>
  slot.userId === null
    ? `component:${slot.componentId}`
    : `component:${slot.componentId}:user:${slot.userId}`

const invalid = (message: string) => new ValidationError({ message })

/** Fails with the rule's message when it refuses the value. */
const check = (problem: string | null) =>
  problem === null ? Effect.void : Effect.fail(invalid(problem))

/** A secret's value, or `null` when none is stored. Names are not checked: callers do. */
export const openSecret = (slot: SecretSlot) =>
  Effect.gen(function* () {
    const sealed = yield* (yield* ComponentStore).findSecret(slot)
    if (sealed === undefined) return null
    const secrets = yield* Secrets
    return Redacted.value(yield* secrets.open(componentSecretPurpose(slot), sealed))
  })

/** Seals and stores a secret's value. Names are not checked: callers do. */
export const sealSecret = (slot: SecretSlot, value: string) =>
  Effect.gen(function* () {
    yield* check(secretValueProblem(value))
    const secrets = yield* Secrets
    yield* (yield* ComponentStore).saveSecret(
      slot,
      yield* secrets.seal(componentSecretPurpose(slot), value),
    )
  })

/**
 * The person a component keeps a secret for: a member id, and (for reads) still active. While they
 * are deactivated their secrets are kept but not handed out, and nothing new is stored for them.
 */
const activePerson = (userId: string) =>
  Effect.gen(function* () {
    if (!Schema.is(UserId)(userId)) return yield* invalid("userId is not a member id")
    return (yield* (yield* Authz).workspaceRole(userId)) === null ? null : userId
  })

export const readSecret = (id: ComponentId, name: string, forUser: string | null = null) =>
  Effect.gen(function* () {
    yield* check(secretNameProblem(name))
    const userId = forUser === null ? null : yield* activePerson(forUser)
    if (forUser !== null && userId === null) return null
    return yield* openSecret({ componentId: id, userId, name })
  })

export const writeSecret = (
  id: ComponentId,
  name: string,
  value: string,
  forUser: string | null = null,
) =>
  Effect.gen(function* () {
    yield* check(secretNameProblem(name))
    const userId = forUser === null ? null : yield* activePerson(forUser)
    if (forUser !== null && userId === null) {
      return yield* invalid("That person is not an active member")
    }
    yield* sealSecret({ componentId: id, userId, name }, value)
  })

export const removeSecret = (id: ComponentId, name: string, forUser: string | null = null) =>
  Effect.gen(function* () {
    yield* check(secretNameProblem(name))
    if (forUser !== null && !Schema.is(UserId)(forUser)) {
      return yield* invalid("userId is not a member id")
    }
    yield* (yield* ComponentStore).deleteSecret({
      componentId: id,
      userId: forUser as UserId | null,
      name,
    })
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

/** A member found by a search: `email` only where the viewer may see it. */
export interface ComponentMemberMatch extends Omit<ComponentMember, "email"> {
  readonly email: string | null
}

/**
 * Active members matching `query`, as the app's member directory shows them to `viewerId`: every
 * active member to any active member, guests included, with emails (shown and matched) only where
 * the viewer may see them. An unknown or deactivated viewer gets none.
 */
export const searchMembers = (viewerId: string, query: string, limit: number) =>
  Effect.gen(function* () {
    yield* check(userSearchProblem(query, limit))
    if (!Schema.is(UserId)(viewerId)) return []
    const authz = yield* Authz
    const role = yield* authz.workspaceRole(viewerId)
    if (role === null) return []
    const viewer = { id: viewerId, role }
    const rows = yield* (yield* IdentityReads).searchMembers(
      query.trim(),
      limit,
      seesAllEmails(role) ? "all" : viewerId,
    )
    if (rows.length === 0) return []
    const fallback = yield* workspaceLocale
    return rows.map((row): ComponentMemberMatch => ({
      id: row.userId,
      name: row.displayName,
      email: emailVisible(viewer, row.userId) ? row.email : null,
      role: row.role,
      locale: Schema.is(Locale)(row.locale) ? row.locale : fallback,
    }))
  })

/**
 * The teams an active member may see, as the app lists them: workspace teams and the own teams of
 * projects they may see, by name. An unknown or deactivated viewer gets none.
 */
export const teamsSeenBy = (viewerId: string) =>
  Effect.gen(function* () {
    if (!Schema.is(UserId)(viewerId)) return []
    const role = yield* (yield* Authz).workspaceRole(viewerId)
    if (role === null) return []
    const teams = yield* (yield* IdentityReads).listTeams({ _tag: "user", userId: viewerId, role })
    return teams
      .map((team) => ({ id: team.id as string, name: team.name, projectId: team.projectId }))
      .toSorted((a, b) => a.name.localeCompare(b.name))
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

/** At most this many ids per `memberAllowed` call. */
const ALLOWED_MAX = 1_000

/** The ids among `ids` an active member may do `action` on: `memberCan` for many, in one query. */
export const memberAllowed = (userId: string, action: string, ids: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    if (!isResourceAction(action)) return yield* invalid(`Unknown action: ${action}`)
    if (ids.length > ALLOWED_MAX) return yield* invalid(`At most ${ALLOWED_MAX} ids`)
    if (!Schema.is(UserId)(userId)) return []
    const required = minimumRole(action)
    const held = yield* (yield* ComponentData).rolesOn(userId, ids.filter(Schema.is(EntityId)))
    return held
      .filter(({ role }) => roleAtLeast(role, required))
      .map(({ id }) => id as string) as ReadonlyArray<string>
  })

/**
 * Whether an active member holds `permission`: workspace-wide, or with `projectId` also through a
 * role assigned on that project.
 */
export const memberHolds = (userId: string, permission: Permission, projectId: string | null) =>
  Effect.gen(function* () {
    if (!Schema.is(UserId)(userId)) return false
    const authz = yield* Authz
    const role = yield* authz.workspaceRole(userId)
    if (role === null) return false
    return yield* authz.requirePermission(permission, projectId ?? undefined).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
      Effect.provideService(CurrentActor, { _tag: "user", userId, role }),
    )
  })

const componentActor = (id: ComponentId): Actor => ({ _tag: "system", reason: `component:${id}` })

export interface ComponentNotification {
  readonly userId: string
  readonly title: string
  readonly body: string | null
  readonly path: string
  readonly groupKey: string
  /**
   * One of the component's registered notification kinds as stored (`<id>:ping`, or a bare kind
   * it kept from a built-in feature), so each person's switches for it apply; `null` sends a plain
   * `component` one.
   */
  readonly kind: string | null
  /** The item a kind's notification is about; its recipient must be able to read it. */
  readonly entityId: string | null
  /** An outside thing it is about: one of its link providers and that provider's key. */
  readonly link: { readonly id: string; readonly key: string } | null
}

/**
 * A notification from a component to one member, through the usual inbox, push and email.
 * Returns whether it was written (a recipient who cannot read its item gets none).
 */
export const sendComponentNotification = (id: ComponentId, notification: ComponentNotification) =>
  Effect.gen(function* () {
    const { userId, title, body, path, groupKey, kind, entityId, link } = notification
    yield* check(notificationProblem(notification))
    if (!Schema.is(UserId)(userId)) return yield* invalid("userId is not a member id")
    const fullKind = kind
    const bare = fullKind !== null && Schema.is(BareNotificationKind)(fullKind)
    if (fullKind !== null && !bare && !Schema.is(ComponentNotificationKind)(fullKind)) {
      return yield* invalid(`${kind} is not a notification kind name`)
    }
    if (entityId !== null && (fullKind === null || !Schema.is(EntityId)(entityId))) {
      return yield* invalid("Only a notification of a registered kind names an entity id")
    }
    // A built-in feature's kind always named its item, and its stored rows still do.
    if (bare && entityId === null) {
      return yield* invalid(`A ${fullKind} notification names its item (itemId)`)
    }
    const linkKey = link === null ? null : externalKey(id, link.id, link.key)
    if (linkKey !== null && parseExternalKey(linkKey) === null) {
      return yield* invalid("A link is one of its providers and a key of 1 to 300 characters")
    }
    return yield* Command.make("component.notify", {
      input: Schema.Struct({}),
      output: Schema.Boolean,
      idempotent: false,
      authorize: () => Effect.void,
      run: () =>
        Effect.gen(function* () {
          const input = { componentId: id, userId, title, body, path, groupKey, link: linkKey }
          const sent =
            fullKind === null
              ? yield* notifyComponent(input)
              : yield* notifyComponentKind({
                  ...input,
                  kind: fullKind,
                  entityId: entityId as EntityId | null,
                  projectId: null,
                  actorId: null,
                })
          yield* record({
            action: "component.notify",
            ...(entityId === null ? {} : { entityId: entityId as EntityId }),
            details: {
              componentId: id,
              userId,
              sent,
              ...(fullKind === null ? {} : { kind: fullKind }),
            },
          })
          return sent
        }),
    }).execute({})
  }).pipe(Effect.provideService(CurrentActor, componentActor(id)))

/** Whose open tabs a component's realtime push reaches. */
export type ComponentRealtimeTarget =
  /** One member. */
  | { readonly to: "user"; readonly userId: string }
  /** Everyone who can read the item, checked per subscriber. */
  | { readonly to: "readers"; readonly entityId: string }
  /** Every member. */
  | { readonly to: "workspace" }

/** Tells `target`'s open tabs that `topic` changed; nobody outside it receives it. */
export const publishComponentRealtime = (
  id: ComponentId,
  target: ComponentRealtimeTarget,
  topic: string,
  data: unknown,
) =>
  Effect.gen(function* () {
    if (target.to === "user" && !Schema.is(UserId)(target.userId)) {
      return yield* invalid("userId is not a member id")
    }
    if (target.to === "readers" && !Schema.is(EntityId)(target.entityId)) {
      return yield* invalid("entityId is not an entity id")
    }
    yield* check(topicProblem(topic))
    yield* check(realtimeDataProblem(data))
    const json = data === undefined ? "null" : JSON.stringify(data)
    const bus = yield* EventBus
    yield* bus.publish([
      {
        _tag: "ComponentRealtime",
        audience: target.to,
        userId: target.to === "user" ? (target.userId as UserId) : null,
        componentId: id,
        topic,
        data: JSON.parse(json) as unknown,
        entityId: target.to === "readers" ? (target.entityId as EntityId) : null,
        projectId: null,
        actorId: null,
        version: null,
      },
    ])
  })

/**
 * An audit entry `component.<id>.<action>`, as the current actor: the component acting for a
 * person (the log shows both) or as itself.
 */
export const recordComponentTrail = (
  id: ComponentId,
  entry: { readonly action: string; readonly details: Readonly<Record<string, unknown>> },
) =>
  Effect.gen(function* () {
    // Not a command, so the allowlist is checked here: the assistant writes no audit entries.
    const actor = yield* CurrentActor
    if (
      actor._tag === "component" &&
      !componentMayRun(actor.onBehalfOf, actor.assistant, "component.trail")
    ) {
      return yield* new Forbidden({
        action: "component.trail",
        message: "Components may not run component.trail",
      })
    }
    yield* check(trailActionProblem(entry.action))
    yield* writeTrail({
      action: `component.${id}.${entry.action}`,
      details: { ...entry.details, componentId: id },
    })
  })
