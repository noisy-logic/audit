import "../test/dom.ts"
import { describe, expect, test } from "bun:test"
// Loaded after dom.ts registers the Lingui macro mock.
const { navIconName, sidebarViewFor } = await import("./navigation.ts")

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
