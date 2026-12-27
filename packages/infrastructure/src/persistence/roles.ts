/**
 * Permissions, roles and role assignments over Postgres. Rights themselves resolve in
 * `AccessStore.grants` (`grantsOf`), one query per request.
 */
import { RoleStore, type AssignmentRecord, type RoleRecord } from "@audit/application/roles/ports"
import { permissions, roleAssignments, rolePermissions, roles } from "@audit/db/schema"
import type { ProjectId, TeamId, UserId } from "@audit/domain/ids"
import type { Permission, PermissionScope } from "@audit/domain/permissions"
import type { WorkspaceRole } from "@audit/domain/roles"
import type { LocalizedText, RoleAssignmentId } from "@audit/domain/roles/schema"
import { and, eq, notInArray, type SQL, sql } from "drizzle-orm"
import { Effect, Layer } from "effect"
import { Db } from "../database.ts"
import { type GrantRow, grantsOf, toGrants } from "./authz.ts"
import { uniqueViolation } from "./errors.ts"

/** Whether a permission's component is enabled (or core's, or not extracted yet). */
const activeComponent = (componentId: SQL) => sql`(${componentId} is null or not exists (
  select 1 from components c where c.id = ${componentId} and c.status <> 'enabled'))`

interface RoleRow {
  readonly id: string
  readonly kind: "component" | "custom"
  readonly component_id: string | null
  readonly name: LocalizedText
  readonly description: LocalizedText
  readonly permissions: ReadonlyArray<Permission>
  readonly pending_permissions: ReadonlyArray<Permission> | null
  readonly assignment_count: number
}

const roleRows = (where: SQL, lock: boolean) => sql`
  select r.id, r.kind, r.component_id, r.name, r.description, r.pending_permissions,
    coalesce((select array_agg(rp.permission order by rp.permission)
      from role_permissions rp where rp.role_id = r.id), '{}') as permissions,
    (select count(*)::int from role_assignments ra where ra.role_id = r.id) as assignment_count
  from roles r where ${where}
  order by r.kind, r.name ->> 'en'
  ${lock ? sql`for update of r` : sql``}`

const toRole = (row: RoleRow): RoleRecord => ({
  id: row.id,
  kind: row.kind,
  componentId: row.component_id,
  name: row.name,
  description: row.description,
  permissions: row.permissions,
  pendingPermissions: row.pending_permissions,
  assignmentCount: row.assignment_count,
})

const toAssignment = (row: typeof roleAssignments.$inferSelect): AssignmentRecord => ({
  id: row.id as RoleAssignmentId,
  roleId: row.roleId,
  userId: row.userId as UserId | null,
  teamId: row.teamId as TeamId | null,
  projectId: row.projectId as ProjectId | null,
  assignedBy: row.assignedBy as UserId | null,
  createdAt: row.createdAt,
})

/** People a role reaches, directly or through a team, by a condition on `ra` and `rp`. */
const holdersOf = (roleCondition: SQL) => sql`
  select distinct coalesce(ra.user_id, tm.user_id) as user_id
  from role_assignments ra
  join role_permissions rp on rp.role_id = ra.role_id
  left join team_members tm on tm.team_id = ra.team_id
  where ${roleCondition} and coalesce(ra.user_id, tm.user_id) is not null`

export const RoleStoreLive = Layer.effect(
  RoleStore,
  Effect.gen(function* () {
    const db = yield* Db

    const userIds = (query: SQL) =>
      db.execute<{ user_id: UserId }>(query).pipe(
        Effect.map((result) => result.rows.map((row) => row.user_id)),
        Effect.orDie,
      )

    return RoleStore.of({
      listPermissions: () =>
        db
          .execute<{
            id: Permission
            component_id: string | null
            scope: PermissionScope
            grantable: boolean
            default_roles: ReadonlyArray<WorkspaceRole>
            title: LocalizedText | null
            description: LocalizedText | null
            active: boolean
          }>(
            sql`select p.*, ${activeComponent(sql`p.component_id`)} as active
              from permissions p order by p.component_id nulls first, p.id`,
          )
          .pipe(
            Effect.map((result) =>
              result.rows.map((row) => ({
                id: row.id,
                componentId: row.component_id,
                scope: row.scope,
                grantable: row.grantable,
                defaultRoles: row.default_roles,
                title: row.title,
                description: row.description,
                active: row.active,
              })),
            ),
            Effect.orDie,
          ),
      memberGrants: (userId) =>
        db.execute<GrantRow>(grantsOf(userId, { includeDeactivated: true })).pipe(
          Effect.map((result) => toGrants(result.rows)),
          Effect.orDie,
        ),
      countMembers: () =>
        db
          .execute<{ role: WorkspaceRole; count: number }>(
            sql`select m.role, count(*)::int as count from workspace_members m
              join user_profiles up on up.user_id = m.user_id and up.deactivated_at is null
              group by m.role`,
          )
          .pipe(
            Effect.map((result) => {
              const counts: Record<WorkspaceRole, number> = {
                owner: 0,
                admin: 0,
                member: 0,
                guest: 0,
              }
              for (const row of result.rows) counts[row.role] = row.count
              return counts
            }),
            Effect.orDie,
          ),
      listRoles: () =>
        db.execute<RoleRow>(roleRows(sql`true`, false)).pipe(
          Effect.map((result) => result.rows.map(toRole)),
          Effect.orDie,
        ),
      lockRole: (roleId) =>
        db.execute<RoleRow>(roleRows(sql`r.id = ${roleId}`, true)).pipe(
          Effect.map((result) => {
            const row = result.rows[0]
            return row === undefined ? undefined : toRole(row)
          }),
          Effect.orDie,
        ),
      insertRole: (role) =>
        db.insert(roles).values(role).pipe(Effect.asVoid, Effect.catch(uniqueViolation)),
      updateRole: (roleId, changes) =>
        db
          .update(roles)
          .set({
            ...(changes.name === undefined ? {} : { name: changes.name }),
            ...(changes.description === undefined ? {} : { description: changes.description }),
            ...(changes.pendingPermissions === undefined
              ? {}
              : {
                  pendingPermissions:
                    changes.pendingPermissions === null ? null : [...changes.pendingPermissions],
                }),
            updatedAt: new Date(),
          })
          .where(eq(roles.id, roleId))
          .pipe(Effect.asVoid, Effect.catch(uniqueViolation)),
      setRolePermissions: (roleId, wanted) =>
        Effect.gen(function* () {
          yield* db
            .delete(rolePermissions)
            .where(
              and(
                eq(rolePermissions.roleId, roleId),
                notInArray(rolePermissions.permission, [...wanted]),
              ),
            )
          yield* db
            .insert(rolePermissions)
            .values(wanted.map((permission) => ({ roleId, permission })))
            .onConflictDoNothing()
        }).pipe(Effect.orDie),
      deleteRole: (roleId) =>
        db.delete(roles).where(eq(roles.id, roleId)).pipe(Effect.asVoid, Effect.orDie),
      listAssignments: (filter) =>
        db
          .select()
          .from(roleAssignments)
          .where(
            and(
              filter.roleId === undefined ? undefined : eq(roleAssignments.roleId, filter.roleId),
              filter.userId === undefined ? undefined : eq(roleAssignments.userId, filter.userId),
              filter.teamId === undefined ? undefined : eq(roleAssignments.teamId, filter.teamId),
            ),
          )
          .orderBy(roleAssignments.createdAt)
          .pipe(
            Effect.map((rows) => rows.map(toAssignment)),
            Effect.orDie,
          ),
      insertAssignment: (assignment) =>
        db
          .insert(roleAssignments)
          .values(assignment)
          .returning()
          .pipe(
            Effect.map((rows) => toAssignment(rows[0]!)),
            Effect.catch(uniqueViolation),
          ),
      deleteAssignment: (id) =>
        db
          .delete(roleAssignments)
          .where(eq(roleAssignments.id, id))
          .returning()
          .pipe(
            Effect.map((rows) => (rows[0] === undefined ? undefined : toAssignment(rows[0]))),
            Effect.orDie,
          ),
      holders: (roleIds) =>
        roleIds.length === 0
          ? Effect.succeed([])
          : userIds(
              holdersOf(
                sql`ra.role_id in (${sql.join(
                  roleIds.map((id) => sql`${id}`),
                  sql`, `,
                )})`,
              ),
            ),
      teamMembers: (teamId) =>
        userIds(sql`select user_id from team_members where team_id = ${teamId}`),
      componentHolders: (componentId) =>
        userIds(sql`
          select m.user_id from workspace_members m
          join permissions p on m.role = any(p.default_roles)
          where p.component_id = ${componentId}
          union
          ${holdersOf(
            sql`rp.permission in (select id from permissions where component_id = ${componentId})`,
          )}`),
      permissionHolders: (wanted) =>
        wanted.length === 0
          ? Effect.succeed([])
          : userIds(
              holdersOf(
                sql`rp.permission in (${sql.join(
                  wanted.map((permission) => sql`${permission}`),
                  sql`, `,
                )})`,
              ),
            ),
      syncComponentPermissions: (componentId, declared) =>
        Effect.gen(function* () {
          const ids = declared.map(({ definition }) => definition.id as string)
          const removed = yield* db
            .delete(permissions)
            .where(
              and(
                eq(permissions.componentId, componentId),
                ids.length === 0 ? undefined : notInArray(permissions.id, ids),
              ),
            )
            .returning({ id: permissions.id })
          for (const { definition, title, description } of declared) {
            const row = {
              scope: definition.scope,
              grantable: definition.grantable,
              defaultRoles: [...definition.defaultRoles],
              title,
              description,
            }
            yield* db
              .insert(permissions)
              .values({ id: definition.id, componentId, ...row })
              .onConflictDoUpdate({
                target: permissions.id,
                set: row,
                setWhere: eq(permissions.componentId, componentId),
              })
          }
          return { removed: removed.map((row) => row.id as Permission) }
        }).pipe(Effect.orDie),
    })
  }),
)
