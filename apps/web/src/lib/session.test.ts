import "../../test/dom.ts"
import { beforeEach, describe, expect, test } from "bun:test"
import { serveApi } from "../../test/api.ts"
import type { Me } from "@audit/domain/identity/schema"
import { sessionQuery } from "./queries.ts"

const member: Me = {
  userId: "0190a3c4-0000-7000-8000-0000000000aa" as Me["userId"],
  email: "ana@example.test",
  displayName: "Ana",
  title: null,
  role: "member",
  timezone: "UTC",
  locale: null,
  twoFactorEnabled: false,
  twoFactorRequired: false,
  workspace: {
    name: "Workspace",
    defaultLocale: "en",
    defaultTheme: "system",
    accentColor: "#4f46e5",
    membersCanInvite: true,
    editorSourceMode: false,
  },
  editor: { sourceMode: false, vimKeys: false },
}

const runSession = () => sessionQuery.queryFn!({} as never) as Promise<unknown>

beforeEach(() => localStorage.clear())

describe("sessionQuery", () => {
  test("a network failure keeps the person last seen signed in", async () => {
    serveApi((request) => (request.url.pathname === "/api/me" ? Response.json(member) : undefined))
    expect(await runSession()).toEqual(member)
    serveApi(() => {
      throw new TypeError("Failed to fetch")
    })
    expect(await runSession()).toEqual(member)
  })

  test("the server saying not signed in signs out, even after an offline spell", async () => {
    serveApi((request) => (request.url.pathname === "/api/me" ? Response.json(member) : undefined))
    await runSession()
    serveApi(() =>
      Response.json({ _tag: "Unauthorized", message: "Not signed in" }, { status: 401 }),
    )
    expect(await runSession()).toBeNull()
    serveApi(() => {
      throw new TypeError("Failed to fetch")
    })
    await expect(runSession()).rejects.toBeDefined()
  })
})
