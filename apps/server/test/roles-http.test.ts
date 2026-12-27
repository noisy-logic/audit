/**
 * The roles API end to end: who may read the catalogue, making and giving a custom role, the
 * session telling the person their new permissions, and the explanation of where they come from.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Me } from "@audit/domain/identity/schema"
import type {
  EffectivePermissions,
  PermissionInfo,
  Role,
  RoleAssignment,
} from "@audit/domain/roles/schema"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { addPerson, PASSWORD, type Person, setupWorkspace } from "@audit/testkit/fixtures"
import { type RunningServer, startServer } from "../src/main.ts"

let db: TestDatabase
let running: RunningServer
let origin: string
let member: Person
let ownerCookie: string
let adminCookie: string
let memberCookie: string

const freePort = (): number => {
  const probe = Bun.serve({ port: 0, fetch: () => new Response() })
  const port = probe.port ?? 0
  probe.stop(true)
  return port
}

const signIn = async (email: string): Promise<string> => {
  const response = await fetch(`${origin}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ email, password: PASSWORD }),
  })
  expect(response.status).toBe(200)
  return response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ")
}

/** A fresh proof that it is the person, for role management. */
const proofOf = async (cookie: string) => {
  const response = await fetch(`${origin}/api/auth/reauthenticate`, {
    method: "POST",
    headers: { cookie, origin, "content-type": "application/json" },
    body: JSON.stringify({ action: "roles.manage", password: PASSWORD }),
  })
  return ((await response.json()) as { proof: string }).proof
}

/** Changes to roles and assignments carry a fresh proof, as the interface sends them. */
const needsProof = (method: string, path: string) =>
  method !== "GET" &&
  (path.startsWith("/api/roles") || path.startsWith("/api/role-assignments")) &&
  !path.endsWith("/confirm")

const send = async (method: string, path: string, cookie: string, body?: unknown) =>
  fetch(`${origin}${path}`, {
    method,
    headers: {
      cookie,
      origin,
      "content-type": "application/json",
      ...(needsProof(method, path) ? { "reauth-proof": await proofOf(cookie) } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })

beforeAll(async () => {
  db = await makeTestDatabase()
  const port = freePort()
  origin = `http://localhost:${port}`
  running = await startServer({ ...db.config, port, url: new URL(origin) })
  const owner = await setupWorkspace(db)
  const admin = await addPerson(db, owner, "Ada Admin", "admin")
  member = await addPerson(db, owner, "Max Member", "member")
  ownerCookie = await signIn(owner.email)
  adminCookie = await signIn(admin.email)
  memberCookie = await signIn(member.email)
}, 60_000)

afterAll(async () => {
  await running?.stop()
  await db?.drop()
})

describe("roles over HTTP", () => {
  test("the catalogue is for roles.manage holders, titled in every language", async () => {
    expect((await send("GET", "/api/roles", memberCookie)).status).toBe(403)
    const permissions = (await (
      await send("GET", "/api/permissions", adminCookie)
    ).json()) as ReadonlyArray<PermissionInfo>
    expect(permissions.find((permission) => permission.id === "trail.read")).toEqual({
      id: "trail.read",
      componentId: null,
      scope: "workspace",
      grantable: true,
      defaultRoles: ["owner", "admin"],
      active: true,
      title: {
        en: "Read the audit log",
        "pt-BR": "Ler o registro de auditoria",
        es: "Leer el registro de auditoría",
      },
      description: expect.objectContaining({ en: expect.any(String) }),
    })
    const roles = (await (
      await send("GET", "/api/roles", adminCookie)
    ).json()) as ReadonlyArray<Role>
    expect(roles.map((role) => [role.id, role.kind])).toEqual([
      ["owner", "builtin"],
      ["admin", "builtin"],
      ["member", "builtin"],
      ["guest", "builtin"],
    ])
  })

  test("a custom role given to a member shows in their session and is explained", async () => {
    const created = await send("POST", "/api/roles", adminCookie, {
      name: "Auditors",
      permissions: ["trail.read"],
    })
    expect(created.status).toBe(200)
    const role = (await created.json()) as Role
    expect(role).toMatchObject({ kind: "custom", name: { en: "Auditors" }, assignmentCount: 0 })

    const given = await send("POST", "/api/role-assignments", adminCookie, {
      roleId: role.id,
      userId: member.userId,
    })
    expect(given.status).toBe(200)
    const assignment = (await given.json()) as RoleAssignment

    const me = (await (await send("GET", "/api/me", memberCookie)).json()) as Me
    expect(me.permissions.workspace).toContain("trail.read")
    expect((await send("GET", "/api/trail", memberCookie)).status).toBe(200)

    const explained = (await (
      await send("GET", `/api/members/${member.userId}/permissions`, memberCookie)
    ).json()) as EffectivePermissions
    expect(explained.permissions.find((entry) => entry.permission === "trail.read")).toEqual({
      permission: "trail.read",
      projectId: null,
      sources: [{ _tag: "Assigned", assignmentId: assignment.id, roleId: role.id, teamId: null }],
    })

    expect(
      (await send("DELETE", `/api/role-assignments/${assignment.id}`, adminCookie)).status,
    ).toBe(204)
    expect((await send("GET", "/api/trail", memberCookie)).status).toBe(403)
  })

  test("role management needs a fresh proof, good once", async () => {
    const without = await fetch(`${origin}/api/roles`, {
      method: "POST",
      headers: { cookie: adminCookie, origin, "content-type": "application/json" },
      body: JSON.stringify({ name: "Unconfirmed", permissions: ["trail.read"] }),
    })
    expect(without.status).toBe(403)
    const proof = await proofOf(adminCookie)
    const create = (name: string) =>
      fetch(`${origin}/api/roles`, {
        method: "POST",
        headers: {
          cookie: adminCookie,
          origin,
          "content-type": "application/json",
          "reauth-proof": proof,
        },
        body: JSON.stringify({ name, permissions: ["trail.read"] }),
      })
    expect((await create("Confirmed once")).status).toBe(200)
    expect((await create("Confirmed twice")).status).toBe(403)
    // Another person's proof is not this session's.
    const ownerProof = await proofOf(ownerCookie)
    const borrowed = await fetch(`${origin}/api/roles`, {
      method: "POST",
      headers: {
        cookie: adminCookie,
        origin,
        "content-type": "application/json",
        "reauth-proof": ownerProof,
      },
      body: JSON.stringify({ name: "Borrowed", permissions: ["trail.read"] }),
    })
    expect(borrowed.status).toBe(403)
  })

  test("a role holding what only the owner holds is refused to an admin", async () => {
    const refused = await send("POST", "/api/roles", adminCookie, {
      name: "Owners in all but name",
      permissions: ["members.delete"],
    })
    expect(refused.status).toBe(422)
    const edited = await send(
      "PATCH",
      "/api/roles/00000000-0000-7000-8000-000000000000",
      ownerCookie,
      {
        name: "Nobody",
      },
    )
    expect(edited.status).toBe(404)
  })
})
