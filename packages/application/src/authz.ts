/**
 * The one place that decides who may do what. Every command and query calls it.
 *
 * `Authz` holds the policy; `AccessStore` is the narrow data port it reads roles and settings from.
 * A person's workspace rights resolve in one query, cached for the request (`RightsCache`).
 */
import { actorUserId, CurrentActor } from "@audit/domain/actor"
import { Forbidden, NotFound } from "@audit/domain/errors"
import type { EntityId, UserId } from "@audit/domain/ids"
import type { WorkspaceSettings } from "@audit/domain/identity/schema"
import {
  delegatedCapabilities,
  type Grant,
  holds,
  isWorkspaceCapability,
  minimumRole,
  type Permission,
  permissionComponent,
  type ResourceAction,
  resolveRights,
  type Rights,
  type WorkspaceCapability,
} from "@audit/domain/permissions"
import { type ResourceRole, roleAtLeast, type WorkspaceRole } from "@audit/domain/roles"
import { Context, Effect, Layer } from "effect"

export interface RightsCacheShape {
  /** `load`'s answer for `userId`, loaded at most once while this cache lives. */
  readonly get: (userId: UserId, load: Effect.Effect<Rights | null>) => Effect.Effect<Rights | null>
}

/**
 * Resolved rights for the current request. Requests provide a fresh one (`makeRightsCache`), so
 * every check in a request reads one resolution; jobs and anything else load afresh each time.
 */
export const RightsCache = Context.Reference<RightsCacheShape>("@audit/application/RightsCache", {
  defaultValue: () => ({ get: (_userId, load) => load }),
})

export const makeRightsCache = (): RightsCacheShape => {
  const loaded = new Map<UserId, Rights | null>()
  return {
    get: (userId, load) =>
      loaded.has(userId)
        ? Effect.succeed(loaded.get(userId) ?? null)
        : Effect.tap(load, (rights) => Effect.sync(() => loaded.set(userId, rights))),
  }
}

export interface RebuildScope {
  readonly userId?: UserId
  /** Rebuild this container and the containers inside it. */
  readonly containerId?: EntityId
}

export interface AuthzShape {
  /** Workspace role of an active member, `null` for strangers and deactivated people. */
  readonly workspaceRole: (userId: UserId) => Effect.Effect<WorkspaceRole | null>
  readonly roleOn: (userId: UserId, entityId: EntityId) => Effect.Effect<ResourceRole | null>
  /**
   * Fails with `NotFound` when the actor cannot see the entity (so its existence does not leak) and
   * with `Forbidden` when they can see it but lack the role for `action`.
   */
  readonly requireOn: (
    action: ResourceAction,
    entityId: EntityId,
  ) => Effect.Effect<void, Forbidden | NotFound, CurrentActor>
  /** A workspace-wide right: built-in role defaults and workspace-wide role assignments only. */
  readonly requireCapability: (
    capability: WorkspaceCapability,
  ) => Effect.Effect<void, Forbidden, CurrentActor>
  /**
   * Any permission, core's or a component's. With `projectId`, a role assigned on that project
   * counts too (for project-scoped permissions). The assistant never uses a component's permission.
   */
  readonly requirePermission: (
    permission: Permission,
    projectId?: string,
  ) => Effect.Effect<void, Forbidden, CurrentActor>
  /**
   * What a person may do, `null` for strangers and deactivated people. Cached for the request, so
   * check it again in a later request after changing it.
   */
  readonly rights: (userId: UserId) => Effect.Effect<Rights | null>
  readonly can: (
    action: ResourceAction,
    entityId: EntityId,
  ) => Effect.Effect<boolean, never, CurrentActor>
  /**
   * Like `can("entity.read", …)`, but a soft-deleted entity counts: whether the actor could read
   * it before it was deleted. Only for telling people about a deletion.
   */
  readonly couldRead: (entityId: EntityId) => Effect.Effect<boolean, never, CurrentActor>
  /**
   * `can(action, entityId)` for many users, as event fan-out needs it (with `includeDeleted`,
   * `couldRead`). The returned check looks the entity up at most once and each user's role at most
   * once, however often it runs, so keep it only as long as its answers may be reused (one event).
   * `null` (a non-user actor) checks existence alone, as `can` does.
   */
  readonly readersOf: (
    action: ResourceAction,
    entityId: EntityId,
    options: { readonly includeDeleted: boolean },
  ) => Effect.Effect<(userId: UserId | null) => Effect.Effect<boolean>>
  /** Rebuilds materialised container access; run in the transaction that changed grants. */
  readonly rebuild: (scope: RebuildScope) => Effect.Effect<void>
}

export class Authz extends Context.Service<Authz, AuthzShape>()("@audit/application/Authz") {}

export interface AccessStoreShape {
  /** Workspace role of an active member, `null` for strangers and deactivated people. */
  readonly workspaceRole: (userId: UserId) => Effect.Effect<WorkspaceRole | null>
  /**
   * An active member's built-in role and every grant reaching them (defaults and assignments,
   * ignored ones too, which `resolveRights` drops), in one query; `null` otherwise.
   */
  readonly grants: (
    userId: UserId,
  ) => Effect.Effect<{ readonly role: WorkspaceRole; readonly grants: ReadonlyArray<Grant> } | null>
  /** Effective resource role on the entity, ignoring whether it is soft-deleted. */
  readonly roleOn: (userId: UserId, entityId: EntityId) => Effect.Effect<ResourceRole | null>
  /** `includeDeleted`: soft-deleted entities count as existing. */
  readonly entityExists: (
    entityId: EntityId,
    options: { readonly includeDeleted: boolean },
  ) => Effect.Effect<boolean>
  /** The declared workspace settings; keys never stored or no longer valid read as defaults. */
  readonly workspaceSettings: () => Effect.Effect<WorkspaceSettings>
  /** Rebuilds materialised container access; run in the transaction that changed grants. */
  readonly rebuild: (scope: RebuildScope) => Effect.Effect<void>
}

export class AccessStore extends Context.Service<AccessStore, AccessStoreShape>()(
  "@audit/application/AccessStore",
) {}

export const authzLayer: Layer.Layer<Authz, never, AccessStore> = Layer.effect(
  Authz,
  Effect.gen(function* () {
    const store = yield* AccessStore

    const requireOn = (action: ResourceAction, entityId: EntityId) =>
      Effect.gen(function* () {
        const actor = yield* CurrentActor
        const userId = actorUserId(actor)
        if (userId === null) {
          if (yield* store.entityExists(entityId, { includeDeleted: false })) return
          return yield* new NotFound({ entity: "entity", id: entityId })
        }
        const role = yield* store.roleOn(userId, entityId)
        if (role === null || !(yield* store.entityExists(entityId, { includeDeleted: false }))) {
          return yield* new NotFound({ entity: "entity", id: entityId })
        }
        if (!roleAtLeast(role, minimumRole(action))) {
          return yield* new Forbidden({
            action,
            message: `${action} needs the ${minimumRole(action)} role`,
          })
        }
      })

    const rights = (userId: UserId) =>
      Effect.gen(function* () {
        const cache = yield* RightsCache
        return yield* cache.get(
          userId,
          Effect.map(store.grants(userId), (found) =>
            found === null ? null : resolveRights(found.role, found.grants),
          ),
        )
      })

    const requirePermission = (permission: Permission, projectId?: string) =>
      Effect.gen(function* () {
        const actor = yield* CurrentActor
        if (actor._tag === "system") return
        const delegated =
          isWorkspaceCapability(permission) && delegatedCapabilities[permission] === true
        const assistant = actor._tag === "component" && actor.assistant
        if (assistant && !delegated) {
          return yield* new Forbidden({
            action: permission,
            message: "Not available to the assistant",
          })
        }
        // A component acts with the delegated core rights plus its own permissions, never others'.
        const own =
          actor._tag === "component" && permissionComponent(permission) === actor.componentId
        if (actor._tag === "component" && !delegated && !own) {
          return yield* new Forbidden({
            action: permission,
            message: "Not available to components",
          })
        }
        const userId = actorUserId(actor)
        // A component acting as itself holds its own permissions and nothing else.
        if (userId === null) {
          if (own) return
          return yield* new Forbidden({
            action: permission,
            message: `${permission} is not allowed`,
          })
        }
        const held = yield* rights(userId)
        if (held === null || !holds(held, permission, projectId ?? null)) {
          return yield* new Forbidden({
            action: permission,
            message: `${permission} is not allowed`,
          })
        }
        // Inviting with `invites.create` alone follows the workspace setting; whoever manages
        // invites (the owner and admins by default) always may.
        if (permission === "invites.create" && !holds(held, "invites.manage")) {
          const settings = yield* store.workspaceSettings()
          if (!settings.membersCanInvite) {
            return yield* new Forbidden({
              action: permission,
              message: "Members may not invite people in this workspace",
            })
          }
        }
      })

    return Authz.of({
      workspaceRole: store.workspaceRole,
      roleOn: store.roleOn,
      requireOn,
      requireCapability: (capability) => requirePermission(capability),
      requirePermission,
      rights,
      can: (action, entityId) =>
        requireOn(action, entityId).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        ),
      couldRead: (entityId) =>
        Effect.gen(function* () {
          // `roleOn` ignores `deletedAt`, so the grants that applied before deletion still count.
          const userId = actorUserId(yield* CurrentActor)
          if (userId !== null && (yield* store.roleOn(userId, entityId)) === null) return false
          return yield* store.entityExists(entityId, { includeDeleted: true })
        }),
      readersOf: (action, entityId, { includeDeleted }) =>
        Effect.gen(function* () {
          const exists = yield* Effect.cached(store.entityExists(entityId, { includeDeleted }))
          const byUser = new Map<UserId, Effect.Effect<boolean>>()
          return (userId: UserId | null) =>
            Effect.gen(function* () {
              if (userId === null) return yield* exists
              let check = byUser.get(userId)
              if (check === undefined) {
                check = yield* Effect.cached(
                  Effect.gen(function* () {
                    const role = yield* store.roleOn(userId, entityId)
                    if (role === null || !roleAtLeast(role, minimumRole(action))) return false
                    return yield* exists
                  }),
                )
                byUser.set(userId, check)
              }
              return yield* check
            })
        }),
      rebuild: store.rebuild,
    })
  }),
)
