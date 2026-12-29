/**
 * Component settings as use cases: a form read for a browser (secrets only as set or not set), a
 * change checked field by field and audited without secret values, and the values a running
 * component reads (secrets included). Non-secret values live in `component_settings`; secret ones
 * are sealed in `component_secrets` under a name the component cannot write itself. After a
 * change, every instance's components hear of it (`InstanceSignals`).
 */
import { actorUserId, CurrentActor } from "@audit/domain/actor"
import type { ComponentId, SettingField } from "@audit/domain/components/manifest"
import { type ComponentSettingsView, settingValueProblem } from "@audit/domain/components/settings"
import { Forbidden, NotFound, ValidationError } from "@audit/domain/errors"
import { ColumnId, EntityId, ProjectId, UserId } from "@audit/domain/ids"
import { Effect, Schema } from "effect"
import { Authz } from "../authz.ts"
import * as Command from "../command.ts"
import { currentUser } from "../current-user.ts"
import { ProjectReads, ProjectStore } from "../projects/ports.ts"
import { InstanceSignals } from "../shared/signals.ts"
import { record } from "../trail.ts"
import { openSecret, sealSecret } from "./host.ts"
import { ComponentStore, type SettingsOwner, type StoredComponent } from "./ports.ts"

export const SETTINGS_SIGNAL = "component.settings"

/** What every instance hears after a change: whose form and which keys, never values. */
export interface SettingsSignal {
  readonly componentId: ComponentId
  readonly scope: SettingsOwner["scope"]
  readonly userId?: string
  readonly projectId?: string
  readonly keys: ReadonlyArray<string>
}

/** The sealed slot of a secret field: per person for theirs, per project for a project's. */
const secretSlot = (id: ComponentId, owner: SettingsOwner, key: string) => ({
  componentId: id,
  userId: owner.scope === "user" ? owner.userId : null,
  name: `@setting:${owner.scope}:${owner.scope === "project" ? owner.projectId : ""}:${key}`,
})

const fieldsOf = (component: StoredComponent, scope: SettingsOwner["scope"]) =>
  component.manifest.contributes?.settings?.[scope] ?? []

/** An installed component (enabled or not): settings outlive a disabled component. */
const installedComponent = (id: ComponentId) =>
  Effect.gen(function* () {
    const component = yield* (yield* ComponentStore).find(id)
    if (component === undefined || component.status === "uninstalled") {
      return yield* new NotFound({ entity: "component", id })
    }
    return component
  })

/**
 * Who may read and change a form. The workspace's: the workspace settings right, or the owner
 * for a component that starts before sign-in (an auth provider). A project's: its settings
 * right. A person's: that person only.
 */
const requireSettingsAccess = (component: StoredComponent, owner: SettingsOwner) =>
  Effect.gen(function* () {
    const authz = yield* Authz
    switch (owner.scope) {
      case "workspace":
        return yield* authz.requireCapability(
          component.manifest.phase === "boot" ? "components.manage" : "workspace.settings",
        )
      case "project":
        return yield* authz.requireOn("project.settings", owner.projectId)
      case "user": {
        const userId = yield* currentUser("component.settings")
        if (userId !== owner.userId) {
          return yield* new Forbidden({
            action: "component.settings",
            message: "Only the person may change their own settings",
          })
        }
      }
    }
  })

/** Stored values, then defaults; with `secrets`, secret values opened (never for a browser). */
const valuesOf = (
  component: StoredComponent,
  owner: SettingsOwner,
  options: { readonly secrets: boolean },
) =>
  Effect.gen(function* () {
    const stored = yield* (yield* ComponentStore).readSettings(component.id, owner)
    const values: Record<string, unknown> = {}
    const secrets: Record<string, boolean> = {}
    for (const field of fieldsOf(component, owner.scope)) {
      if (field.type === "secret") {
        const value = yield* openSecret(secretSlot(component.id, owner, field.key))
        secrets[field.key] = value !== null
        if (options.secrets && value !== null) values[field.key] = value
        continue
      }
      const value = stored[field.key] ?? field.default
      if (value !== undefined) values[field.key] = value
    }
    return { values, secrets }
  })

/** One form for a browser: fields, values and which secrets are set. */
export const componentSettingsView = (id: ComponentId, owner: SettingsOwner) =>
  Effect.gen(function* () {
    const component = yield* installedComponent(id)
    yield* requireSettingsAccess(component, owner)
    const { values, secrets } = yield* valuesOf(component, owner, { secrets: false })
    const view: ComponentSettingsView = {
      componentId: id,
      scope: owner.scope,
      fields: fieldsOf(component, owner.scope),
      values,
      secrets,
    }
    return view
  })

/** What a running component reads: defaults, stored values and secrets. */
export const componentSettingsValues = (id: ComponentId, owner: SettingsOwner) =>
  Effect.gen(function* () {
    const component = yield* installedComponent(id)
    return (yield* valuesOf(component, owner, { secrets: true })).values
  })

/** A member, project or channel the person changing the form may see, or a column of its project. */
const referenceProblem = (field: SettingField, value: string, owner: SettingsOwner) =>
  Effect.gen(function* () {
    const authz = yield* Authz
    if (field.type === "column") {
      // A column of one of the project's live boards: the picker offers no other.
      const column = Schema.is(ColumnId)(value)
        ? yield* (yield* ProjectStore).findColumn(value)
        : undefined
      const [board] =
        column === undefined ? [] : yield* (yield* ProjectReads).listBoards([column.boardId])
      return owner.scope === "project" &&
        board !== undefined &&
        board.deletedAt === null &&
        board.projectId === owner.projectId
        ? null
        : `${field.key} names no column of this project's boards`
    }
    if (field.type === "member") {
      return Schema.is(UserId)(value) && (yield* authz.workspaceRole(value)) !== null
        ? null
        : `${field.key} is not an active member`
    }
    return Schema.is(EntityId)(value) && (yield* authz.can("entity.read", value))
      ? null
      : `${field.key} names no ${field.type} you can see`
  })

const UpdateInput = Schema.Struct({
  componentId: Schema.String,
  owner: Schema.Unknown,
  values: Schema.Record(Schema.String, Schema.Unknown),
})

/**
 * Changes some fields of one form: each value checked against its field (`null` clears it, which
 * a required field without a default refuses), all or nothing. The audit entry lists the keys,
 * with the new values of the fields that are not secret.
 */
const updateSettings = Command.make("component.settings.update", {
  input: UpdateInput,
  output: Schema.Struct({ keys: Schema.Array(Schema.String) }),
  authorize: (input) =>
    Effect.flatMap(installedComponent(input.componentId as ComponentId), (component) =>
      requireSettingsAccess(component, input.owner as SettingsOwner),
    ),
  run: (input) =>
    Effect.gen(function* () {
      const id = input.componentId as ComponentId
      const owner = input.owner as SettingsOwner
      const component = yield* installedComponent(id)
      const fields = new Map(fieldsOf(component, owner.scope).map((field) => [field.key, field]))
      const store = yield* ComponentStore
      const plain: Record<string, unknown> = {}
      const audited: Record<string, unknown> = {}
      for (const [key, value] of Object.entries(input.values)) {
        const field = fields.get(key)
        if (field === undefined) {
          return yield* new ValidationError({ field: key, message: `${key} is not a setting` })
        }
        if (value === null) {
          if (field.required === true && field.default === undefined) {
            return yield* new ValidationError({ field: key, message: `${key} is required` })
          }
        } else {
          const problem =
            settingValueProblem(field, value) ??
            (field.type === "member" ||
            field.type === "project" ||
            field.type === "channel" ||
            field.type === "column"
              ? yield* referenceProblem(field, value as string, owner)
              : null)
          if (problem !== null) return yield* new ValidationError({ field: key, message: problem })
        }
        if (field.type !== "secret") {
          plain[key] = value
          audited[key] = value
          continue
        }
        const slot = secretSlot(id, owner, key)
        if (value === null) yield* store.deleteSecret(slot)
        else yield* sealSecret(slot, value as string)
        audited[key] = value === null ? "cleared" : "set"
      }
      yield* store.writeSettings(id, owner, plain, actorUserId(yield* CurrentActor))
      yield* record({
        action: "component.settings.changed",
        ...(owner.scope === "project" ? { projectId: owner.projectId } : {}),
        details: {
          componentId: id,
          scope: owner.scope,
          ...(owner.scope === "user" ? { userId: owner.userId } : {}),
          values: audited,
        },
      })
      return { keys: Object.keys(input.values) }
    }),
})

/** Changes a form, then tells every instance's running component which keys changed. */
export const updateComponentSettings = (
  id: ComponentId,
  owner: SettingsOwner,
  values: Readonly<Record<string, unknown>>,
) =>
  Effect.gen(function* () {
    const { keys } = yield* updateSettings.execute({ componentId: id, owner, values })
    const signal: SettingsSignal = {
      componentId: id,
      scope: owner.scope,
      ...(owner.scope === "user" ? { userId: owner.userId } : {}),
      ...(owner.scope === "project" ? { projectId: owner.projectId } : {}),
      keys,
    }
    yield* (yield* InstanceSignals).publish(SETTINGS_SIGNAL, signal)
    return yield* componentSettingsView(id, owner)
  })

/** A form's owner from what a request names: `me` is the signed-in person. */
export const settingsOwner = (scope: "workspace" | "me" | "project", projectId?: string) =>
  Effect.gen(function* () {
    if (scope === "workspace") return { scope: "workspace" } as const satisfies SettingsOwner
    if (scope === "me") {
      const userId = yield* currentUser("component.settings")
      return { scope: "user", userId } as const satisfies SettingsOwner
    }
    if (!Schema.is(ProjectId)(projectId)) {
      return yield* new ValidationError({ field: "projectId", message: "Not a project id" })
    }
    return { scope: "project", projectId } as const satisfies SettingsOwner
  })
