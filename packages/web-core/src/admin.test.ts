import { describe, expect, test } from "bun:test"
import type { PermissionInfo, Role } from "@audit/domain/roles/schema"
import { grantablePermissions, mayManageRole, trailCsv } from "./admin.ts"

const permission = (id: string, extra: Partial<PermissionInfo> = {}): PermissionInfo => ({
  id: id as PermissionInfo["id"],
  componentId: id.includes(":") ? id.split(":")[0]! : null,
  scope: "workspace",
  grantable: true,
  defaultRoles: [],
  active: true,
  title: { en: id },
  description: { en: id },
  ...extra,
})

const role = (permissions: ReadonlyArray<string>, kind: Role["kind"] = "custom"): Role =>
  ({
    id: "r",
    kind,
    componentId: null,
    name: { en: "R" },
    description: { en: "" },
    permissions,
    pendingPermissions: null,
    assignmentCount: 0,
  }) as unknown as Role

describe("grantablePermissions", () => {
  test("offers only what the person holds, never takeover rights or inactive ones", () => {
    const catalog = [
      permission("teams.manage"),
      permission("trail.read"),
      permission("roles.manage", { grantable: false }),
      permission("workspace.settings"),
      permission("mail:accounts.manage"),
      permission("calendar:share", { active: false }),
    ]
    const held = [
      "teams.manage",
      "roles.manage",
      "workspace.settings",
      "mail:accounts.manage",
      "calendar:share",
    ]
    expect(grantablePermissions(catalog, held).map((entry) => entry.id)).toEqual([
      "teams.manage",
      "mail:accounts.manage",
    ])
  })
})

describe("mayManageRole", () => {
  test("a custom role only when every permission in it is held; built-in never", () => {
    expect(mayManageRole(role(["teams.manage"]), ["teams.manage"])).toBe(true)
    expect(mayManageRole(role(["teams.manage", "trail.read"]), ["teams.manage"])).toBe(false)
    expect(mayManageRole(role([], "builtin"), ["teams.manage"])).toBe(false)
  })
})

test("the CSV quotes separators and defuses spreadsheet formulas", () => {
  const csv = trailCsv([
    {
      seq: 1,
      at: new Date("2026-01-02T03:04:05Z"),
      actorName: '=HYPERLINK("x")',
      actorType: "user",
      action: "project.created",
      entityType: "project",
      entityId: "a,b",
      projectId: null,
    },
  ])
  expect(csv.split("\n")[1]).toBe(
    `1,2026-01-02T03:04:05.000Z,"'=HYPERLINK(""x"")",user,project.created,project,"a,b",`,
  )
})
