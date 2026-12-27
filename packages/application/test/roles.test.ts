/**
 * Roles over a real database: the default matrix, the escalation rules (each path of the security
 * review's findings 5 to 8 and 27), teams, guests, components' roles while disabled, a component
 * update that widens an assigned role, and the audit entries every change leaves.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Authz } from "@audit/application/authz"
import * as identity from "@audit/application/identity/commands"
import { getMe } from "@audit/application/identity/queries"
import { createProject } from "@audit/application/projects/commands"
import * as roles from "@audit/application/roles/commands"
import { effectivePermissions, listRoles } from "@audit/application/roles/queries"
import type { ProjectId, TeamId, UserId } from "@audit/domain/ids"
import { CORE_PERMISSIONS, type Permission, type Rights } from "@audit/domain/permissions"
import type { RoleAssignmentId } from "@audit/domain/roles/schema"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import {
  addPerson,
  exitAs,
  type Person,
  runAs,
  setupWorkspace,
  system,
} from "@audit/testkit/fixtures"
import { Cause, Effect, type Exit, Option } from "effect"

let database: TestDatabase
let owner: Person
let admin: Person
let member: Person
let other: Person
let guest: Person
let projectA: ProjectId
let projectB: ProjectId

/** Core's capabilities a built-in role holds by default, sorted. */
const core = (role: string) =>
  CORE_PERMISSIONS.filter((permission) =>
    (permission.defaultRoles as ReadonlyArray<string>).includes(role),
  )
    .map((permission): string => permission.id)
    .toSorted()

const outcome = (exit: Exit.Exit<unknown, unknown>) =>
  exit._tag === "Success"
    ? "ok"
    : Cause.findErrorOption(exit.cause).pipe(
        Option.map((error) =>
          typeof error === "object" && error !== null && "_tag" in error
            ? String(error._tag)
            : "unknown",
        ),
        Option.getOrElse(() => "defect"),
      )

const rightsOf = (person: Person) =>
  runAs(
    database,
    system,
  )(
    Effect.gen(function* () {
      return yield* (yield* Authz).rights(person.userId)
    }),
  )

const workspacePermissions = async (person: Person): Promise<Array<string>> =>
  Array.from<string>((await rightsOf(person))?.workspace ?? []).toSorted()

/** A component's access, as its runtime registers it. */
const register = (
  componentId: string,
  permissions: ReadonlyArray<{
    readonly name: string
    readonly scope?: "workspace" | "project"
    readonly defaultRoles?: ReadonlyArray<"admin" | "member" | "guest">
  }>,
  componentRoles: ReadonlyArray<{
    readonly name: string
    readonly permissions: ReadonlyArray<string>
  }>,
) =>
  runAs(
    database,
    system,
  )(
    roles.registerComponentAccess.execute({
      componentId,
      permissions: permissions.map((permission) => ({
        name: permission.name,
        scope: permission.scope ?? "workspace",
        grantable: true,
        defaultRoles: [...(permission.defaultRoles ?? [])],
        title: { en: permission.name },
        description: { en: "" },
      })),
      roles: componentRoles.map((role) => ({
        name: role.name,
        title: { en: role.name },
        description: { en: "" },
        permissions: [...role.permissions],
      })),
    }),
  )

const createRole = (by: Person, name: string, permissions: ReadonlyArray<Permission>) =>
  exitAs(database, by.actor)(roles.createRole.execute({ name, permissions: [...permissions] }))

const roleOf = async (by: Person, name: string, permissions: ReadonlyArray<Permission>) => {
  const exit = await createRole(by, name, permissions)
  if (exit._tag !== "Success") throw new Error(`${name}: ${outcome(exit)}`)
  return exit.value
}

const assign = (
  by: Person,
  roleId: string,
  to: { readonly userId?: UserId; readonly teamId?: TeamId; readonly projectId?: ProjectId },
) => exitAs(database, by.actor)(roles.assignRole.execute({ roleId, ...to }))

const assigned = async (
  by: Person,
  roleId: string,
  to: { readonly userId?: UserId; readonly teamId?: TeamId; readonly projectId?: ProjectId },
) => {
  const exit = await assign(by, roleId, to)
  if (exit._tag !== "Success") throw new Error(`assign ${roleId}: ${outcome(exit)}`)
  return exit.value.id
}

const unassign = (assignmentId: RoleAssignmentId) =>
  runAs(database, owner.actor)(roles.unassignRole.execute(assignmentId))

const newTeam = async (slug: string, lead?: Person) => {
  const teamId = await runAs(
    database,
    owner.actor,
  )(identity.createTeam.execute({ name: slug, slug }))
  if (lead !== undefined) {
    await runAs(
      database,
      owner.actor,
    )(identity.setTeamMember.execute({ teamId, userId: lead.userId, role: "lead" }))
  }
  return teamId
}

beforeAll(async () => {
  database = await makeTestDatabase()
  owner = await setupWorkspace(database)
  admin = await addPerson(database, owner, "Admin", "admin")
  member = await addPerson(database, owner, "Member", "member")
  other = await addPerson(database, owner, "Other", "member")
  guest = await addPerson(database, owner, "Guest", "guest")
  const create = (key: string) =>
    runAs(database, owner.actor)(createProject.execute({ key, name: key, visibility: "workspace" }))
  projectA = (await create("PRA")).id as ProjectId
  projectB = (await create("PRB")).id as ProjectId
  // `test:secret` is held by the owner alone; `test:publish` applies on projects.
  await register(
    "test",
    [
      { name: "secret" },
      { name: "publish", scope: "project" },
      { name: "export", defaultRoles: ["admin"] },
    ],
    [{ name: "publisher", permissions: ["publish"] }],
  )
}, 120_000)

afterAll(() => database.drop())

describe("the default matrix", () => {
  test("the seeded rows are the domain's table", async () => {
    const rows = await database.superuser<
      Array<{ id: string; scope: string; grantable: boolean; default_roles: Array<string> }>
    >`select id, scope, grantable, default_roles from permissions where component_id is null`
    const byId = new Map(rows.map((row) => [row.id, row]))
    expect(rows).toHaveLength(CORE_PERMISSIONS.length)
    for (const permission of CORE_PERMISSIONS) {
      expect({ id: permission.id, row: byId.get(permission.id) }).toEqual({
        id: permission.id,
        row: {
          id: permission.id,
          scope: permission.scope,
          grantable: permission.grantable,
          default_roles: [...permission.defaultRoles],
        },
      })
    }
  })

  test("each built-in role resolves to today's capabilities", async () => {
    expect(await workspacePermissions(owner)).toEqual(
      [...core("owner"), "test:export", "test:publish", "test:secret"].toSorted(),
    )
    expect(await workspacePermissions(admin)).toEqual([...core("admin"), "test:export"].toSorted())
    expect(await workspacePermissions(member)).toEqual(core("member"))
    expect(await workspacePermissions(guest)).toEqual([])
  })

  test("the session tells the client its own permissions", async () => {
    const me = await runAs(database, member.actor)(getMe)
    expect(me.permissions.projects).toEqual([])
    expect(Array.from<string>(me.permissions.workspace)).toEqual(core("member"))
  })
})

describe("nobody gives what they do not hold", () => {
  test("the never-grantable permissions are refused in any role", async () => {
    for (const permission of [
      "members.manage",
      "private.read",
      "access.override",
      "workspace.settings",
      "roles.manage",
      "components.manage",
      "workspace.transfer",
      "members.delete",
    ] as const) {
      expect([
        permission,
        outcome(await createRole(owner, `never ${permission}`, [permission])),
      ]).toEqual([permission, "ValidationError"])
    }
  })

  test("making a role: an admin cannot put in what only the owner holds", async () => {
    expect(outcome(await createRole(admin, "Secret keepers", ["test:secret"]))).toBe("Forbidden")
    expect(outcome(await createRole(owner, "Secret keepers", ["test:secret"]))).toBe("ok")
  })

  test("assigning: an admin cannot give a role holding what they lack, the owner can", async () => {
    const roleId = await roleOf(owner, "Vault", ["test:secret"])
    expect(outcome(await assign(admin, roleId, { userId: member.userId }))).toBe("Forbidden")
    const assignmentId = await assigned(owner, roleId, { userId: member.userId })
    expect(await workspacePermissions(member)).toContain("test:secret")
    await unassign(assignmentId)
    expect(await workspacePermissions(member)).not.toContain("test:secret")
  })

  test("editing: nobody adds to a role, assigned or not, what they do not hold", async () => {
    const roleId = await roleOf(owner, "Auditors", ["trail.read"])
    const assignmentId = await assigned(owner, roleId, { userId: other.userId })
    const add = (by: Person) =>
      exitAs(
        database,
        by.actor,
      )(roles.updateRole.execute({ roleId, permissions: ["trail.read", "test:secret"] }))
    expect(outcome(await add(admin))).toBe("Forbidden")
    expect(await workspacePermissions(other)).not.toContain("test:secret")
    expect(outcome(await add(owner))).toBe("ok")
    expect(await workspacePermissions(other)).toContain("test:secret")
    await unassign(assignmentId)
  })

  test("a role only roles.manage holders handle: a member with every grantable right cannot", async () => {
    const roleId = await roleOf(owner, "Almost admin", ["trail.read", "teams.manage"])
    const assignmentId = await assigned(owner, roleId, { userId: member.userId })
    expect(outcome(await createRole(member, "Mine", ["trail.read"]))).toBe("Forbidden")
    expect(outcome(await assign(member, roleId, { userId: other.userId }))).toBe("Forbidden")
    // members.manage is never in a role, so a custom role never promotes anyone (finding 6).
    expect(
      outcome(
        await exitAs(
          database,
          member.actor,
        )(identity.changeRole.execute({ userId: other.userId, role: "admin" })),
      ),
    ).toBe("Forbidden")
    await unassign(assignmentId)
  })

  test("invites: their teams' roles must be held by whoever invites", async () => {
    const roleId = await roleOf(owner, "Team vault", ["test:secret"])
    const teamId = await newTeam("vaulted")
    await assigned(owner, roleId, { teamId })
    const invite = (by: Person) =>
      exitAs(
        database,
        by.actor,
      )(
        identity.createInvite.execute({
          email: `x${Date.now()}@example.test`,
          role: "member",
          teamIds: [teamId],
        }),
      )
    expect(outcome(await invite(admin))).toBe("Forbidden")
    expect(outcome(await invite(owner))).toBe("ok")
  })

  test("teams: a lead or an admin adds people only to teams whose roles they hold", async () => {
    const roleId = await roleOf(owner, "Readers of the log", ["trail.read"])
    const lead = await addPerson(database, owner, "Lead", "member")
    const teamId = await newTeam("loggers", lead)
    await assigned(owner, roleId, { teamId })
    const add = (by: Person, who: Person) =>
      exitAs(
        database,
        by.actor,
      )(identity.setTeamMember.execute({ teamId, userId: who.userId, role: "member" }))
    // The lead holds `trail.read` through this very team, but not the second role's permission.
    const vault = await roleOf(owner, "Lead lacks", ["test:secret"])
    await assigned(owner, vault, { teamId })
    expect(outcome(await add(lead, other))).toBe("Forbidden")
    expect(outcome(await add(admin, other))).toBe("Forbidden")
    expect(outcome(await add(owner, other))).toBe("ok")
    expect(await workspacePermissions(other)).toEqual(
      expect.arrayContaining(["trail.read", "test:secret"]),
    )
    await runAs(
      database,
      owner.actor,
    )(identity.removeTeamMember.execute({ teamId, userId: other.userId }))
    expect(await workspacePermissions(other)).not.toContain("trail.read")
  })

  test("acting on a person needs every permission they hold", async () => {
    const roleId = await roleOf(owner, "Shielded", ["test:secret"])
    const target = await addPerson(database, owner, "Shielded One", "member")
    await assigned(owner, roleId, { userId: target.userId })
    const asAdmin = exitAs(database, admin.actor)
    expect(outcome(await asAdmin(identity.resetTwoFactor.execute(target.userId)))).toBe("Forbidden")
    expect(outcome(await asAdmin(identity.revokeSessions.execute(target.userId)))).toBe("Forbidden")
    expect(outcome(await asAdmin(identity.createPasswordResetLink.execute(target.userId)))).toBe(
      "Forbidden",
    )
    expect(outcome(await asAdmin(identity.deactivateMember.execute(target.userId)))).toBe(
      "Forbidden",
    )
    expect(
      outcome(await asAdmin(identity.changeRole.execute({ userId: target.userId, role: "guest" }))),
    ).toBe("Forbidden")
    expect(
      outcome(
        await exitAs(database, owner.actor)(identity.deactivateMember.execute(target.userId)),
      ),
    ).toBe("ok")
    // Deactivated, they hold nothing now but would again: reactivating them is acting on them too.
    expect(outcome(await asAdmin(identity.reactivateMember.execute(target.userId)))).toBe(
      "Forbidden",
    )
  })
})

describe("projects", () => {
  test("a role on one project cannot hold a workspace permission", async () => {
    const roleId = await roleOf(owner, "Wide", ["trail.read"])
    expect(
      outcome(await assign(owner, roleId, { userId: member.userId, projectId: projectA })),
    ).toBe("ValidationError")
  })

  test("a project role gives its project-scoped permissions on that project only", async () => {
    const assignmentId = await assigned(owner, "test:publisher", {
      userId: member.userId,
      projectId: projectA,
    })
    const rights = (await rightsOf(member)) as Rights
    expect(rights.workspace.has("test:publish")).toBe(false)
    expect(rights.projects.get(projectA)?.has("test:publish")).toBe(true)
    expect(rights.projects.has(projectB)).toBe(false)
    const check = (projectId: ProjectId) =>
      exitAs(
        database,
        member.actor,
      )(
        Effect.gen(function* () {
          yield* (yield* Authz).requirePermission("test:publish", projectId)
        }),
      )
    expect(outcome(await check(projectA))).toBe("ok")
    expect(outcome(await check(projectB))).toBe("Forbidden")
    await unassign(assignmentId)
  })
})

describe("guests", () => {
  test("a guest never gets a workspace-wide role, assigned or through a team", async () => {
    const roleId = await roleOf(owner, "Guest wide", ["projects.create"])
    expect(outcome(await assign(owner, roleId, { userId: guest.userId }))).toBe("ValidationError")
    const teamId = await newTeam("guests-too")
    await assigned(owner, roleId, { teamId })
    await runAs(
      database,
      owner.actor,
    )(identity.setTeamMember.execute({ teamId, userId: guest.userId, role: "member" }))
    expect(await workspacePermissions(guest)).toEqual([])
    const explained = await runAs(database, owner.actor)(effectivePermissions(guest.userId))
    expect(explained.ignored).toEqual([
      expect.objectContaining({ roleId, permission: "projects.create", reason: "guest" }),
    ])
  })

  test("a guest's project roles still count", async () => {
    const assignmentId = await assigned(owner, "test:publisher", {
      userId: guest.userId,
      projectId: projectA,
    })
    expect((await rightsOf(guest))?.projects.get(projectA)?.has("test:publish")).toBe(true)
    await unassign(assignmentId)
  })
})

describe("explaining", () => {
  test("each permission lists every grant giving it", async () => {
    const roleId = await roleOf(owner, "Second creator", ["projects.create"])
    const teamId = await newTeam("creators")
    const assignmentId = await assigned(owner, roleId, { teamId })
    await runAs(
      database,
      owner.actor,
    )(identity.setTeamMember.execute({ teamId, userId: other.userId, role: "member" }))
    const explained = await runAs(database, other.actor)(effectivePermissions(other.userId))
    expect(explained.permissions.find((entry) => entry.permission === "projects.create")).toEqual({
      permission: "projects.create",
      projectId: null,
      sources: [
        { _tag: "BuiltIn", role: "member" },
        { _tag: "Assigned", assignmentId, roleId, teamId },
      ],
    })
    expect(outcome(await exitAs(database, member.actor)(effectivePermissions(other.userId)))).toBe(
      "Forbidden",
    )
  })

  test("a role giving an admin capability puts a member under the admins' 2FA policy", async () => {
    const person = await addPerson(database, owner, "Twofa", "member")
    await database.superuser`
      update workspace set settings = settings || '{"twoFactorPolicy": "admins"}'::jsonb`
    expect((await runAs(database, person.actor)(getMe)).twoFactorRequired).toBe(false)
    const roleId = await roleOf(owner, "Log reader", ["trail.read"])
    await assigned(owner, roleId, { userId: person.userId })
    expect((await runAs(database, person.actor)(getMe)).twoFactorRequired).toBe(true)
    await database.superuser`
      update workspace set settings = settings || '{"twoFactorPolicy": "off"}'::jsonb`
  })
})

/** Audit entries about roles and permissions so far. */
const accessEntries = async () =>
  (
    await database.superuser<Array<{ n: number }>>`
      select count(*)::int as n from trail_events where action like 'component.access%'
        or action like 'role.%' or action like 'permission.%'`
  )[0]!.n

describe("components' roles", () => {
  test("a component's role holds only its own permissions", async () => {
    const exit = await exitAs(
      database,
      system,
    )(
      roles.registerComponentAccess.execute({
        componentId: "rogue",
        permissions: [],
        roles: [
          {
            name: "grab",
            title: { en: "Grab" },
            description: { en: "" },
            permissions: ["../test:secret"],
          },
        ],
      }),
    )
    expect(outcome(exit)).toBe("ValidationError")
  })

  test("they are inert while the component is not enabled", async () => {
    await database.superuser`insert into components
      (id, version, name, manifest, package, sha256, size, status, source)
      values ('off', '1.0.0', 'Off', '{}', '\\x00', 'x', 1, 'enabled', 'upload')`
    await register(
      "off",
      [{ name: "read", defaultRoles: ["member"] }],
      [{ name: "reader", permissions: ["read"] }],
    )
    await assigned(owner, "off:reader", { userId: other.userId })
    expect(await workspacePermissions(member)).toContain("off:read")
    expect(await workspacePermissions(other)).toContain("off:read")
    await database.superuser`update components set status = 'disabled' where id = 'off'`
    expect(await workspacePermissions(member)).not.toContain("off:read")
    expect(await workspacePermissions(other)).not.toContain("off:read")
    const explained = await runAs(database, owner.actor)(effectivePermissions(other.userId))
    expect(explained.ignored).toContainEqual(
      expect.objectContaining({ roleId: "off:reader", permission: "off:read", reason: "inactive" }),
    )
    await database.superuser`update components set status = 'enabled' where id = 'off'`
    expect(await workspacePermissions(other)).toContain("off:read")
  })

  test("an update widening an assigned role waits for the owner", async () => {
    await register("wide", [{ name: "a" }, { name: "b" }], [{ name: "role", permissions: ["a"] }])
    await assigned(owner, "wide:role", { userId: other.userId })
    await register(
      "wide",
      [{ name: "a" }, { name: "b" }],
      [{ name: "role", permissions: ["a", "b"] }],
    )
    const role = (await runAs(database, owner.actor)(listRoles)).find((r) => r.id === "wide:role")
    expect(role).toMatchObject({
      permissions: ["wide:a"],
      pendingPermissions: ["wide:a", "wide:b"],
    })
    expect(await workspacePermissions(other)).not.toContain("wide:b")
    expect(
      outcome(await exitAs(database, admin.actor)(roles.confirmRoleUpdate.execute("wide:role"))),
    ).toBe("Forbidden")
    await runAs(database, owner.actor)(roles.confirmRoleUpdate.execute("wide:role"))
    expect(await workspacePermissions(other)).toContain("wide:b")
    // Narrowing applies at once.
    await register("wide", [{ name: "a" }, { name: "b" }], [{ name: "role", permissions: ["b"] }])
    expect(await workspacePermissions(other)).not.toContain("wide:a")
  })

  test("registering again with nothing changed writes nothing", async () => {
    const before = await accessEntries()
    await register("wide", [{ name: "a" }, { name: "b" }], [{ name: "role", permissions: ["b"] }])
    expect(await accessEntries()).toBe(before)
  })
})

describe("the audit log", () => {
  test("every change records what was before and after", async () => {
    const roleId = await roleOf(owner, "Logged", ["trail.read"])
    await runAs(
      database,
      owner.actor,
    )(roles.updateRole.execute({ roleId, permissions: ["trail.read", "teams.manage"] }))
    const assignmentId = await assigned(owner, roleId, { userId: member.userId })
    await unassign(assignmentId)
    await runAs(database, owner.actor)(roles.deleteRole.execute(roleId))
    const rows = await database.superuser<Array<{ action: string; diff: unknown }>>`
      select action, diff from trail_events
      where meta -> 'details' ->> 'roleId' = ${roleId} order by chain_pos nulls last, id`
    expect(rows.map((row) => row.action)).toEqual([
      "role.created",
      "role.updated",
      "role.assigned",
      "role.unassigned",
      "role.deleted",
    ])
    expect(rows[1]?.diff).toEqual({
      permissions: [["trail.read"], ["teams.manage", "trail.read"]],
    })
    expect(rows[2]?.diff).toEqual({ [roleId]: [null, "workspace"] })
    expect(rows[4]?.diff).toEqual({
      name: ["Logged", null],
      permissions: [["teams.manage", "trail.read"], null],
    })
  })
})
