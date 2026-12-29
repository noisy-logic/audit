/**
 * Effective-access SQL. A user's role on an item is the highest role granted to them, their teams
 * or their workspace role, on that item or its ancestors up to the nearest restricted boundary.
 *
 * Containers (the types the `entity_types` registry marks so, copied to `entities.is_container`)
 * have their effective roles materialised in `container_access`. Every entity carries
 * `entities.access_path`, its chain up to that boundary, kept current by triggers, so both checks
 * are a key lookup plus an array overlap. Entities of a component that is installed but not enabled
 * are hidden from every check (`hiddenTypes`).
 *
 * Owners and admins manage all project content and every doc and folder: `adminManaged` is
 * evaluated at query time, so it needs no materialised rows and takes effect as soon as a role
 * changes.
 */
import type { RebuildScope } from "@audit/application/authz"
import type { EntityId, UserId } from "@audit/domain/ids"
import { type SQL, sql } from "drizzle-orm"

/**
 * The entity types of components that are installed but not enabled, as one array: an uncorrelated
 * scalar subquery over `audit_hidden_entity_types()`, so Postgres reads it once per statement however
 * many rows it filters, and the access checks stay small for the planner and JIT. A type whose
 * component has no row is not hidden.
 */
export const hiddenTypes = sql`(select audit_hidden_entity_types())::text[]`

/** `hiddenTypes` for notification kinds (`notification_kinds`). */
export const hiddenKinds = sql`(select audit_hidden_notification_kinds())::text[]`

/**
 * True when the entity under `alias` is in the directory every workspace member can see: a person
 * or a workspace team. A project's own team is not: it is seen by whoever sees its project.
 */
const inDirectory = (alias: string) =>
  sql`(${sql.raw(alias)}.type = 'user' or (${sql.raw(alias)}.type = 'team' and ${sql.raw(alias)}.project_id is null))`

/** True when the entity under `alias` is a project's own team and the user holds a role on that project. */
const visibleProjectTeam = (userId: SQL, alias: string) => sql`(
  ${sql.raw(alias)}.type = 'team' and exists (
    select 1 from container_access pt_ca
    where pt_ca.container_id = ${sql.raw(alias)}.project_id and pt_ca.user_id = ${userId})
)`

export const roleRank = (column: SQL) =>
  sql`case ${column} when 'manager' then 4 when 'editor' then 3 when 'commenter' then 2 when 'viewer' then 1 else 0 end`

/** True when the access entry `ae` grants something to `userId` (directly, via a team or role). */
const entryMatchesUser = (userId: SQL) => sql`(
  (ae.principal_type = 'user' and ae.principal_id = ${userId})
  or (ae.principal_type = 'team' and exists (
    select 1 from team_members tm where tm.team_id = ae.principal_id and tm.user_id = ${userId}))
  or (ae.principal_type = 'role' and ae.principal_role = (
    select wm.role from workspace_members wm where wm.user_id = ${userId}))
)`

/** Deactivated people hold no access at all, whatever their grants say. */
const activeUser = (userId: SQL) => sql`exists (
  select 1 from user_profiles act_p where act_p.user_id = ${userId} and act_p.deactivated_at is null
)`

/**
 * Node ids the user holds a grant on, as an array to overlap with `entities.access_path`. Container
 * grants come from `container_access`; item grants from `access_entries` on non-container
 * resources, so grants stored on a container never count as item grants.
 */
const grantedNodes = (userId: SQL) => sql`(
  select coalesce(array_agg(g.id), '{}') from (
    select ca.container_id as id from container_access ca
    join entities k on k.id = ca.container_id and k.is_container
    where ca.user_id = ${userId}
    union
    select ae.resource_id as id from access_entries ae
    join entities r on r.id = ae.resource_id
    where not r.is_container and ${entryMatchesUser(userId)}
  ) g
)`

/** True when the user is a workspace owner or admin. */
const workspaceAdmin = (userId: SQL) => sql`exists (select 1 from workspace_members adm_m
    where adm_m.user_id = ${userId} and adm_m.role in ('owner', 'admin'))`

/**
 * True when the user is a workspace owner or admin and an entity of `type` in project `projectId`
 * is project content (a project, or anything carrying `project_id`), a doc or a folder, restricted
 * or not. DMs, non-project channels and personal calendars carry no `project_id` and are neither,
 * so they stay private, and so do a person's private docs and folders, which `meta` (a trail
 * row's) marks `personal`. For rows whose entity is gone (purged trail subjects): live entities use
 * `adminManaged`, which also covers what sits in a folder or under a doc.
 */
export const adminManagedKind = (userId: SQL, type: SQL, projectId: SQL, meta: SQL) => sql`(
  ${workspaceAdmin(userId)}
  and (${type} = 'project' or ${projectId} is not null or ${type} in ('doc', 'folder'))
  and (${meta} ->> 'personal') is distinct from 'true'
)`

/**
 * `adminManagedKind` for the entity under `alias`, where "a doc or folder" is any entity whose
 * access path holds one: the doc or folder itself, what is inside a folder, and a doc's comments
 * and files, in a restricted space folder too. A person's private docs and folders (daily notes)
 * are the exception: admins reach them only through the recorded admin read, never through this
 * rule.
 */
const adminManaged = (userId: SQL, alias: string) => sql`(
  ${workspaceAdmin(userId)}
  and (${sql.raw(alias)}.type = 'project' or ${sql.raw(alias)}.project_id is not null
    or exists (select 1 from entities adm_d
      where adm_d.id = any(${sql.raw(alias)}.access_path) and adm_d.type in ('doc', 'folder')))
  and not exists (select 1 from docs adm_p
    where adm_p.id = any(${sql.raw(alias)}.access_path) and adm_p.personal_owner_id is not null)
  and not exists (select 1 from folders adm_f
    where adm_f.id = any(${sql.raw(alias)}.access_path) and adm_f.personal_owner_id is not null)
)`

/** A uuid `in (…)` list; `null` (matching nothing) when empty. */
const uuidList = (values: ReadonlyArray<string>) =>
  values.length === 0
    ? sql`null`
    : sql.join(
        values.map((value) => sql`${value}::uuid`),
        sql`, `,
      )

/**
 * Each person's role on each target, one row (`user_id`, `entity_id`, `role`) per pair that has
 * one. `targets` selects `id`, `access_path`, `type` and `project_id`; `people` selects `user_id`.
 * Deactivated people are dropped before the roles are gathered, not after: filtered at the end,
 * the planner drove the whole union once per profile in the workspace. The targets' paths are
 * unnested once (`nodes`), so grants join on a key instead of testing `any(access_path)` for every
 * pair of target and grant.
 */
const rolesOn = (people: SQL, targets: SQL) => sql`
  with targets as (${targets}),
  people as (select pp.user_id from (${people}) pp where ${activeUser(sql`pp.user_id`)}),
  nodes as (select t.id, n.node from targets t cross join unnest(t.access_path) n(node)),
  roles as (
    select p.user_id, t.id, 'viewer' as role from people p cross join targets t
    where exists (select 1 from nodes tn join entities d on d.id = tn.node
      where tn.id = t.id and ${inDirectory("d")})
    union all
    select p.user_id, t.id, 'viewer' from people p cross join targets t
    where ${visibleProjectTeam(sql`p.user_id`, "t")}
    union all
    select p.user_id, t.id, 'manager' from people p cross join targets t
    where ${adminManaged(sql`p.user_id`, "t")}
    union all
    select p.user_id, tn.id, ca.role from people p cross join nodes tn
    join container_access ca on ca.container_id = tn.node and ca.user_id = p.user_id
    join entities k on k.id = ca.container_id and k.is_container
    union all
    select p.user_id, tn.id, ae.role from people p cross join nodes tn
    join access_entries ae on ae.resource_id = tn.node
    join entities r on r.id = ae.resource_id
    where not r.is_container and ${entryMatchesUser(sql`p.user_id`)}
  )
  select distinct on (r.user_id, r.id) r.user_id, r.id as entity_id, r.role from roles r
  order by r.user_id, r.id, ${roleRank(sql`r.role`)} desc
`

/**
 * Each user's role on each entity, one row (`user_id`, `entity_id`, `role`) per pair that has one.
 * Soft-deleted entities keep the roles their grants gave.
 */
export const rolesOnEntities = (
  userIds: ReadonlyArray<UserId>,
  entityIds: ReadonlyArray<EntityId>,
) =>
  rolesOn(
    sql`select p.user_id from user_profiles p where p.user_id in (${uuidList(userIds)})`,
    sql`select e.id, e.access_path, e.type, e.project_id from entities e
      where e.id in (${uuidList(entityIds)}) and e.type <> all(${hiddenTypes})`,
  )

/**
 * How many active workspace members would start (`gain`) and stop (`lose`) seeing the entity `id`
 * were it placed under `parentId`: its roles now against its roles on the access path it would
 * get there (the same path when it is restricted), with the project that place belongs to. What is
 * inside it inherits along that path, so its audience changes exactly as the entity's does.
 */
export const accessChange = (id: EntityId, parentId: EntityId) => {
  const members = sql`select m.user_id from workspace_members m`
  const before = rolesOn(
    members,
    sql`select e.id, e.access_path, e.type, e.project_id from entities e where e.id = ${id}`,
  )
  const after = rolesOn(
    members,
    sql`select e.id,
        case when e.restricted or e.is_container then e.access_path
          else array[e.id] || p.access_path end as access_path,
        e.type,
        case when p.type = 'project' then p.id else p.project_id end as project_id
      from entities e, entities p where e.id = ${id} and p.id = ${parentId}`,
  )
  return sql`
    with before as (${before}), after as (${after})
    select
      (select count(*)::int from after a where not exists (
        select 1 from before b where b.user_id = a.user_id)) as gain,
      (select count(*)::int from before b where not exists (
        select 1 from after a where a.user_id = b.user_id)) as lose`
}

/** The user's role on one entity, or no row when they have none. */
export const roleOnEntity = (userId: UserId, entityId: EntityId) =>
  rolesOnEntities([userId], [entityId])

/**
 * Condition true when `idColumn` names an entity the user can see. Used by every list, search,
 * backlink, notification fan-out, realtime filter and AI retrieval query. The inner alias is
 * prefixed `vis_` so it never shadows the caller's aliases inside `idColumn`.
 */
export const visibleTo = (
  userId: UserId | SQL,
  idColumn: SQL,
  /**
   * Same grants, but soft-deleted entities count: "could this user see it before deletion". A
   * deleted container has no `container_access` rows left, so the grants held on its path count.
   */
  options: { readonly includeDeleted?: boolean } = {},
) => sql`(${activeUser(sql`${userId}`)}
  and exists (
    select 1 from entities vis_e
    where vis_e.id = ${idColumn} and ${options.includeDeleted === true ? sql`true` : sql`vis_e.deleted_at is null`}
      and vis_e.type <> all(${hiddenTypes})
      and (vis_e.access_path && ${grantedNodes(sql`${userId}`)}
        or ${adminManaged(sql`${userId}`, "vis_e")}
        or ${visibleProjectTeam(sql`${userId}`, "vis_e")}
        or exists (
          select 1 from entities vis_d
          where vis_d.id = any(vis_e.access_path) and ${inDirectory("vis_d")})
        ${
          options.includeDeleted === true
            ? sql`or (vis_e.deleted_at is not null and exists (
          select 1 from access_entries ae
          where ae.resource_id = any(vis_e.access_path) and ${entryMatchesUser(sql`${userId}`)}))`
            : sql``
        })
))`

/** Highest own grant on container `c` for member `m`. */
const ownGrant = sql`(
  select ae.role from access_entries ae
  where ae.resource_id = c.id and (
    (ae.principal_type = 'user' and ae.principal_id = m.user_id)
    or (ae.principal_type = 'team' and exists (
      select 1 from team_members tm where tm.team_id = ae.principal_id and tm.user_id = m.user_id))
    or (ae.principal_type = 'role' and ae.principal_role = m.role)
  )
  order by ${roleRank(sql`ae.role`)} desc limit 1
)`

/**
 * Statements that rebuild `container_access` for the scope: top-level containers first, then the
 * containers inside projects, which inherit unless restricted.
 */
export const rebuildContainerAccess = (scope: RebuildScope): ReadonlyArray<SQL> => {
  const userFilter = scope.userId === undefined ? sql`true` : sql`m.user_id = ${scope.userId}`
  const containerFilter =
    scope.containerId === undefined
      ? sql`true`
      : sql`(c.id = ${scope.containerId} or c.parent_id = ${scope.containerId})`
  const deleteUser = scope.userId === undefined ? sql`true` : sql`ca.user_id = ${scope.userId}`
  const deleteContainer =
    scope.containerId === undefined
      ? sql`true`
      : sql`ca.container_id in (select c.id from entities c where ${containerFilter})`
  return [
    sql`delete from container_access ca where ${deleteUser} and ${deleteContainer}`,
    sql`
      insert into container_access (container_id, user_id, role)
      select c.id, m.user_id, g.role
      from entities c
      cross join workspace_members m
      cross join lateral (select ${ownGrant} as role) g
      where c.is_container and c.deleted_at is null
        and (c.parent_id is null or c.type = 'project')
        and g.role is not null and ${userFilter} and ${containerFilter}
      on conflict (user_id, container_id) do update set role = excluded.role`,
    sql`
      insert into container_access (container_id, user_id, role)
      select c.id, m.user_id, g.role
      from entities c
      join entities parent on parent.id = c.parent_id
      cross join workspace_members m
      cross join lateral (
        select r.role from (
          select ${ownGrant} as role
          union all
          select pa.role from container_access pa
          where not c.restricted and pa.container_id = parent.id and pa.user_id = m.user_id
        ) r where r.role is not null
        order by ${roleRank(sql`r.role`)} desc limit 1
      ) g
      where c.is_container and c.type <> 'project' and c.deleted_at is null
        and ${userFilter} and ${containerFilter}
      on conflict (user_id, container_id) do update set role = excluded.role`,
  ]
}
