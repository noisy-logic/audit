/**
 * Access data over Postgres: workspace roles, effective resource roles, entity existence and
 * visibility. The policy built on it is the application's `authzLayer`.
 */
import { AccessStore } from "@audit/application/authz"
import { entities, userProfiles, workspace, workspaceMembers } from "@audit/db/schema"
import { type Actor, actorUserId } from "@audit/domain/actor"
import type { EntityId, UserId } from "@audit/domain/ids"
import type { WorkspaceSettings } from "@audit/domain/identity/schema"
import type { Grant, Permission, PermissionScope } from "@audit/domain/permissions"
import type { ResourceRole, WorkspaceRole } from "@audit/domain/roles"
import { and, eq, isNull, type SQL, sql } from "drizzle-orm"
import { Effect, Layer } from "effect"
import { Db } from "../database.ts"
import { hiddenTypes, rebuildContainerAccess, roleOnEntity, visibleTo } from "./access.ts"
import { publicSettings } from "./workspace-settings.ts"

export interface GrantRow {
  readonly member_role: WorkspaceRole
  readonly permission: Permission | null
  readonly scope: PermissionScope | null
  readonly active: boolean | null
  readonly project_id: string | null
  readonly assignment_id: string | null
  readonly role_id: string | null
  readonly team_id: string | null
}

/**
 * An active member's (any member's, with `includeDeactivated`) role and every grant reaching them: the permissions their built-in role holds
 * by default, then each permission of each role assigned to them or to a team they are in. One
 * row with null grant columns when they hold none. Rows `resolveRights` ignores (inactive
 * components, a guest's workspace-wide roles, workspace permissions on a project) are kept so the
 * rule lives in one place, the domain.
 */
export const grantsOf = (userId: UserId, { includeDeactivated = false } = {}): SQL => sql`
  select m.role as member_role, g.permission, p.scope,
    p.component_id is null or not exists (
      select 1 from components c where c.id = p.component_id and c.status <> 'enabled') as active,
    g.project_id, g.assignment_id, g.role_id, g.team_id
  from workspace_members m
  join user_profiles up on up.user_id = m.user_id
    and (${sql.raw(String(includeDeactivated))} or up.deactivated_at is null)
  left join lateral (
    select d.id as permission, null::uuid as project_id, null::uuid as assignment_id,
      null::text as role_id, null::uuid as team_id
    from permissions d where m.role = any(d.default_roles)
    union all
    select rp.permission, ra.project_id, ra.id, ra.role_id, ra.team_id
    from role_assignments ra
    join role_permissions rp on rp.role_id = ra.role_id
    where ra.user_id = m.user_id
      or ra.team_id in (select tm.team_id from team_members tm where tm.user_id = m.user_id)
  ) g on true
  left join permissions p on p.id = g.permission
  where m.user_id = ${userId}`

/** `grantsOf`'s rows as the member's role and grants; `null` when there is no row (no member). */
export const toGrants = (
  rows: ReadonlyArray<GrantRow>,
): { readonly role: WorkspaceRole; readonly grants: ReadonlyArray<Grant> } | null => {
  const first = rows[0]
  if (first === undefined) return null
  return {
    role: first.member_role,
    grants: rows.flatMap((row): ReadonlyArray<Grant> =>
      row.permission === null || row.scope === null
        ? []
        : [
            {
              permission: row.permission,
              scope: row.scope,
              active: row.active === true,
              projectId: row.project_id,
              assignment:
                row.assignment_id === null || row.role_id === null
                  ? null
                  : { id: row.assignment_id, roleId: row.role_id, teamId: row.team_id },
            },
          ],
    ),
  }
}

/** SQL condition: `idColumn` is an entity `actor` can see. The system sees everything. */
export const visibilityCondition = (actor: Actor, idColumn: SQL): SQL => {
  const userId = actorUserId(actor)
  return userId === null ? sql`true` : visibleTo(userId, idColumn)
}

/**
 * The slug of project `projectId` as `actor` may read it: `null` unless they may see the project
 * itself. A slug is made from the name, and a name can be confidential, so someone who sees a doc
 * or task inside a restricted project, or only knows that it exists, gets no slug.
 */
export const projectSlugFor = (actor: Actor, projectId: SQL, slug: SQL): SQL<string | null> =>
  sql<string | null>`case when ${visibilityCondition(actor, projectId)} then ${slug} end`

export const AccessStoreLive = Layer.effect(
  AccessStore,
  Effect.gen(function* () {
    const db = yield* Db

    return AccessStore.of({
      workspaceRole: (userId: UserId) =>
        db
          .select({ role: workspaceMembers.role })
          .from(workspaceMembers)
          .innerJoin(userProfiles, eq(userProfiles.userId, workspaceMembers.userId))
          .where(and(eq(workspaceMembers.userId, userId), isNull(userProfiles.deactivatedAt)))
          .pipe(
            Effect.map((rows) => rows[0]?.role ?? null),
            Effect.orDie,
          ),
      grants: (userId: UserId) =>
        db.execute<GrantRow>(grantsOf(userId)).pipe(
          Effect.map((result) => toGrants(result.rows)),
          Effect.orDie,
        ),
      roleOn: (userId: UserId, entityId: EntityId) =>
        db.execute<{ role: ResourceRole }>(roleOnEntity(userId, entityId)).pipe(
          Effect.map((result) => result.rows[0]?.role ?? null),
          Effect.orDie,
        ),
      entityExists: (entityId, { includeDeleted }) =>
        db
          .select({ id: entities.id })
          .from(entities)
          .where(
            and(
              eq(entities.id, entityId),
              includeDeleted ? undefined : isNull(entities.deletedAt),
              sql`${entities.type} <> all(${hiddenTypes})`,
            ),
          )
          .pipe(
            Effect.map((rows) => rows.length > 0),
            Effect.orDie,
          ),
      workspaceSettings: () =>
        db
          .select({ settings: workspace.settings })
          .from(workspace)
          .pipe(
            Effect.map(([row]): WorkspaceSettings => publicSettings(row?.settings)),
            Effect.orDie,
          ),
      rebuild: (scope) =>
        Effect.forEach(rebuildContainerAccess(scope), (statement) => db.execute(statement), {
          discard: true,
        }).pipe(Effect.orDie),
    })
  }),
)
