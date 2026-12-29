import "../test/dom.ts"
import { describe, expect, test } from "bun:test"
// Loaded after dom.ts registers the Lingui macro mock.
const { BUILT_IN_ENTRIES, isEntryActive, navIconName, sidebarViewFor } =
  await import("./navigation.ts")

describe("navigation registry", () => {
  test("unknown icons fall back", () => {
    expect(navIconName("not-an-icon")).toBe("puzzle")
    expect(navIconName("mail")).toBe("mail")
  })
})

describe("sidebarViewFor", () => {
  test("follows the URL", () => {
    expect(sidebarViewFor("/")).toBe("workspace")
    expect(sidebarViewFor("/docs/abc")).toBe("workspace")
    expect(sidebarViewFor("/projects")).toBe("workspace")
    expect(sidebarViewFor("/p/ops/board")).toBe("project")
    expect(sidebarViewFor("/p/ops/t/12")).toBe("project")
    expect(sidebarViewFor("/admin")).toBe("admin")
    expect(sidebarViewFor("/admin/members")).toBe("admin")
    expect(sidebarViewFor("/administrators")).toBe("workspace")
    expect(sidebarViewFor("/settings/profile")).toBe("settings")
  })
})

describe("isEntryActive", () => {
  test("Chat is current in its conversations, threads and saved messages", () => {
    const chat = BUILT_IN_ENTRIES.find((entry) => entry.id === "chat")!
    for (const path of ["/chat", "/c/general", "/c/general/t/1", "/threads", "/saved"]) {
      expect(isEntryActive(chat, path, undefined)).toBe(true)
    }
    expect(isEntryActive(chat, "/calendar", undefined)).toBe(false)
    expect(isEntryActive(chat, "/savedsearch", undefined)).toBe(false)
  })

  test("Projects is current on a project's pages", () => {
    const projects = BUILT_IN_ENTRIES.find((entry) => entry.id === "projects")!
    for (const path of ["/projects", "/p/ops/board", "/p/ops/t/12"]) {
      expect(isEntryActive(projects, path, undefined)).toBe(true)
    }
    expect(isEntryActive(projects, "/people", undefined)).toBe(false)
  })
})
