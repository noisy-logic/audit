import { describe, expect, test } from "bun:test"
import {
  componentPermission,
  CORE_PERMISSIONS,
  type Grant,
  heldPermissions,
  holds,
  ignoredReason,
  isPrivileged,
  isResourceAction,
  minimumRole,
  missing,
  neverGrantable,
  type Permission,
  type PermissionDefinition,
  projectAssignmentProblem,
  resolveRights,
  rolePermissionsProblem,
} from "@audit/domain/permissions"
import type { WorkspaceRole } from "@audit/domain/roles"

describe("resource actions", () => {
  test("a component type's action splits at its last dot", () => {
    expect(isResourceAction("mail:thread.read")).toBe(true)
    expect(minimumRole("mail:thread.read")).toBe("viewer")
    expect(minimumRole("mail:thread.manage_access")).toBe("manager")
    expect(isResourceAction("doc.read")).toBe(true)
  })

  test("names that are no type or no verb are refused", () => {
    for (const value of [
      "mail:thread",
      "mail:thread.",
      "mail:.read",
      ":thread.read",
      "Mail:thread.read",
      "mail:thread:x.read",
      "mail.thread.read",
      "doc.unknown",
      ".read",
    ]) {
      expect({ value, ok: isResourceAction(value) }).toEqual({ value, ok: false })
    }
  })
})

/** The capability table every workspace had before roles existed, copied by hand. */
const TODAY: Record<string, ReadonlyArray<WorkspaceRole>> = {
  "workspace.settings": ["owner", "admin"],
  "members.manage": ["owner", "admin"],
  "invites.create": ["owner", "admin", "member"],
  "invites.manage": ["owner", "admin"],
  "teams.manage": ["owner", "admin"],
  "ai.configure": ["owner", "admin"],
  "trail.read": ["owner", "admin"],
  "projects.create": ["owner", "admin", "member"],
  "channels.create_public": ["owner", "admin", "member"],
  "private.read": ["owner", "admin"],
  "access.override": ["owner", "admin"],
  "workspace.transfer": ["owner"],
  "workspace.delete": ["owner"],
  "members.delete": ["owner"],
  "components.manage": ["owner"],
}

const ROLES: ReadonlyArray<WorkspaceRole> = ["owner", "admin", "member", "guest"]

describe("the default matrix", () => {
  test("each built-in role holds exactly what it held before roles, plus role management", () => {
    for (const role of ROLES) {
      const before = Object.keys(TODAY).filter((capability) => TODAY[capability]!.includes(role))
      const expected = role === "owner" || role === "admin" ? [...before, "roles.manage"] : before
      const now = CORE_PERMISSIONS.filter((permission) =>
        permission.defaultRoles.includes(role),
      ).map((permission): string => permission.id)
      expect({ role, permissions: now.toSorted() }).toEqual({
        role,
        permissions: expected.toSorted(),
      })
    }
  })

  test("every core capability is workspace-wide", () => {
    expect(CORE_PERMISSIONS.every((permission) => permission.scope === "workspace")).toBe(true)
  })
})

describe("never grantable", () => {
  const plan = [
    "members.manage",
    "private.read",
    "access.override",
    "workspace.settings",
    "roles.manage",
    "components.manage",
    "workspace.transfer",
    "workspace.delete",
    "members.delete",
    "ai.configure",
  ]

  test("the plan's list, every workspace.* and auth.* capability, is never grantable", () => {
    for (const permission of [...plan, "workspace.anything_later", "auth", "auth.provider"]) {
      expect({ permission, never: neverGrantable(permission) }).toEqual({ permission, never: true })
    }
    for (const permission of CORE_PERMISSIONS) {
      expect({ id: permission.id, grantable: permission.grantable }).toEqual({
        id: permission.id,
        grantable: !plan.includes(permission.id),
      })
    }
  })

  test("no role may hold one, even when a registry row claims it is grantable", () => {
    const forged = new Map<string, PermissionDefinition>(
      CORE_PERMISSIONS.map((permission) => [permission.id, { ...permission, grantable: true }]),
    )
    for (const permission of plan) {
      expect(
        rolePermissionsProblem({ kind: "custom", componentId: null }, [permission], forged),
      ).toBe(`${permission} is held only through the built-in roles`)
    }
    expect(
      rolePermissionsProblem({ kind: "custom", componentId: null }, ["trail.read"], forged),
    ).toBeNull()
  })
})

describe("roles", () => {
  const publish = componentPermission("test", {
    name: "publish",
    scope: "project",
    grantable: true,
    defaultRoles: ["member"],
  }) as PermissionDefinition
  const other = componentPermission("other", {
    name: "read",
    scope: "workspace",
    grantable: true,
    defaultRoles: [],
  }) as PermissionDefinition
  const registry = new Map<string, PermissionDefinition>(
    [...CORE_PERMISSIONS, publish, other].map((permission) => [permission.id, permission]),
  )

  test("a component's permission is named after it and always held by the owner", () => {
    expect(publish).toEqual({
      id: "test:publish",
      componentId: "test",
      scope: "project",
      grantable: true,
      defaultRoles: ["owner", "member"],
    })
    expect(
      componentPermission("test", {
        name: "Bad Name",
        scope: "workspace",
        grantable: true,
        defaultRoles: [],
      }),
    ).toBeTypeOf("string")
  })

  test("a component's role holds only that component's permissions", () => {
    const role = { kind: "component", componentId: "test" } as const
    expect(rolePermissionsProblem(role, ["test:publish"], registry)).toBeNull()
    expect(rolePermissionsProblem(role, ["other:read"], registry)).toContain("only that component")
    expect(rolePermissionsProblem(role, ["trail.read"], registry)).toContain("only that component")
  })

  test("a custom role holds grantable permissions of anyone, but at least one", () => {
    const role = { kind: "custom", componentId: null } as const
    expect(rolePermissionsProblem(role, ["trail.read", "test:publish"], registry)).toBeNull()
    expect(rolePermissionsProblem(role, [], registry)).toBe("A role holds at least one permission")
    expect(rolePermissionsProblem(role, ["nope:nothing"], registry)).toBe(
      "Unknown permission nope:nothing",
    )
  })

  test("a role on one project cannot hold a workspace permission", () => {
    expect(projectAssignmentProblem(["test:publish"], registry)).toBeNull()
    expect(projectAssignmentProblem(["test:publish", "trail.read"], registry)).toContain(
      "trail.read applies to the whole workspace",
    )
    expect(projectAssignmentProblem(["other:read"], registry)).not.toBeNull()
  })
})

const grant = (
  permission: Permission,
  projectId: string | null,
  extra: Partial<Grant> = {},
): Grant => ({
  permission,
  scope: "project",
  active: true,
  projectId,
  assignment: { id: "a1", roleId: "r1", teamId: null },
  ...extra,
})

describe("resolving rights", () => {
  test("roles add to the defaults; ignored grants give nothing", () => {
    const rights = resolveRights("member", [
      grant("projects.create", null, { assignment: null, scope: "workspace" }),
      grant("trail.read", null, { scope: "workspace" }),
      grant("test:publish", "p1"),
      grant("test:off", null, { active: false }),
      grant("teams.manage", "p1", { scope: "workspace" }),
    ])
    expect([...rights.workspace].toSorted()).toEqual(["projects.create", "trail.read"])
    expect([...(rights.projects.get("p1") ?? [])]).toEqual(["test:publish"])
    expect(holds(rights, "test:publish", "p1")).toBe(true)
    expect(holds(rights, "test:publish")).toBe(false)
    expect(holds(rights, "teams.manage", "p1")).toBe(false)
  })

  test("a guest keeps defaults and project roles but no workspace-wide role", () => {
    const rights = resolveRights("guest", [
      grant("trail.read", null, { scope: "workspace" }),
      grant("test:publish", "p1"),
    ])
    expect([...rights.workspace]).toEqual([])
    expect(holds(rights, "test:publish", "p1")).toBe(true)
    expect(ignoredReason("guest", grant("trail.read", null))).toBe("guest")
  })

  test("covering a person means holding each of their permissions where they hold it", () => {
    const actor = resolveRights("admin", [grant("trail.read", null, { scope: "workspace" })])
    const target = resolveRights("member", [
      grant("trail.read", null, { scope: "workspace" }),
      grant("test:publish", "p1"),
    ])
    expect(missing(actor, heldPermissions(target))).toEqual([
      { permission: "test:publish", projectId: "p1" },
    ])
  })

  test("a role giving an admin capability makes a member privileged for the 2FA policy", () => {
    expect(isPrivileged(resolveRights("member", []))).toBe(false)
    expect(isPrivileged(resolveRights("member", [grant("projects.create", null)]))).toBe(false)
    expect(
      isPrivileged(resolveRights("member", [grant("trail.read", null, { scope: "workspace" })])),
    ).toBe(true)
    expect(isPrivileged(resolveRights("admin", []))).toBe(true)
  })
})
