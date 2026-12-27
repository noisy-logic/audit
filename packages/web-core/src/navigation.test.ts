import "../test/dom.ts"
import { describe, expect, test } from "bun:test"
// Loaded after dom.ts registers the Lingui macro mock.
const { navIconName, navigationEntries, registerNavigationEntry, sidebarViewFor } =
  await import("./navigation.ts")

describe("navigation registry", () => {
  test("runtime entries must stay inside the app and unknown icons fall back", () => {
    expect(() =>
      registerNavigationEntry({ id: "bad", label: "Bad", icon: "mail", path: "https://x.test" }),
    ).toThrow()
    expect(() =>
      registerNavigationEntry({ id: "bad", label: "Bad", icon: "mail", path: "//x.test" }),
    ).toThrow()
    expect(navIconName("not-an-icon")).toBe("puzzle")
    expect(navIconName("mail")).toBe("mail")
  })

  test("a runtime entry joins the list until removed, and registering its id again replaces it", () => {
    let changes = 0
    const stop = navigationEntries.subscribe(() => changes++)
    const remove = registerNavigationEntry({
      id: "mail",
      label: "Mail",
      icon: "mail",
      path: "/x/mail",
    })
    const replaced = registerNavigationEntry({
      id: "mail",
      label: "Post",
      icon: "mail",
      path: "/x/mail",
    })
    const mine = navigationEntries.get().filter((entry) => entry.id === "component:mail")
    expect(mine.map((entry) => entry.label())).toEqual(["Post"])
    remove()
    expect(navigationEntries.get().filter((entry) => entry.id === "component:mail")).toHaveLength(1)
    expect(changes).toBe(2)
    replaced()
    expect(navigationEntries.get().some((entry) => entry.id === "component:mail")).toBe(false)
    stop()
  })
})

describe("sidebarViewFor", () => {
  test("follows the URL", () => {
    expect(sidebarViewFor("/")).toBe("workspace")
    expect(sidebarViewFor("/docs/abc")).toBe("workspace")
    expect(sidebarViewFor("/projects")).toBe("workspace")
    expect(sidebarViewFor("/p/OPS/board")).toBe("project")
    expect(sidebarViewFor("/p/OPS/t/12")).toBe("project")
    expect(sidebarViewFor("/admin")).toBe("admin")
    expect(sidebarViewFor("/admin/members")).toBe("admin")
    expect(sidebarViewFor("/administrators")).toBe("workspace")
    expect(sidebarViewFor("/settings/profile")).toBe("settings")
  })
})
