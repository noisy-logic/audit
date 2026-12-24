import "../../../test/dom.ts"
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { act, cleanup, waitFor, within } from "@testing-library/react"
import { Puzzle } from "lucide-react"
import { serveApi } from "../../../test/api.ts"
import { renderWithProviders } from "../../../test/render.tsx"
import { admin, member, seedShell } from "./fixtures.ts"
// Loaded after dom.ts registers the Lingui macro mock.
const { SidebarProvider } = await import("@audit/ui/sidebar.tsx")
const { AppSidebar } = await import("./app-sidebar.tsx")
const { MobileTabBar } = await import("./mobile-tab-bar.tsx")
const { default: MoreDrawer } = await import("./more-drawer.tsx")
const { CommandPalette } = await import("../palette/command-palette.tsx")
const { setCommandPaletteOpen } = await import("../palette/palette-store.ts")
const { BUILT_IN_ENTRIES, navEntriesFor, navIcon, registerNavigationEntry, sidebarViewFor } =
  await import("./navigation.tsx")

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  serveApi(() => undefined)
})

afterEach(() => {
  act(() => setCommandPaletteOpen(false))
  cleanup()
})

const memberAccess = { admin: false, manager: false }
const labels = (entries: ReadonlyArray<{ label: () => string }>) =>
  entries.map((entry) => entry.label())

const renderSidebar = (route: string, me = member) =>
  renderWithProviders(
    <SidebarProvider defaultOpen>
      <AppSidebar me={me} />
    </SidebarProvider>,
    { route, seed: (queryClient) => seedShell(queryClient) },
  )

const renderPalette = async (route: string, me = member) => {
  const view = await renderWithProviders(
    <SidebarProvider defaultOpen>
      <CommandPalette me={me} />
    </SidebarProvider>,
    { route, seed: (queryClient) => seedShell(queryClient) },
  )
  act(() => setCommandPaletteOpen(true))
  const dialog = await within(document.body).findByRole("dialog")
  return { ...view, dialog }
}

const optionNames = (dialog: HTMLElement) =>
  within(dialog)
    .getAllByRole("option")
    .map((option) => option.textContent ?? "")

describe("navigation registry", () => {
  test("the workspace sidebar lists every sidebar entry of the workspace view", async () => {
    const { getByRole } = await renderSidebar("/")
    const nav = getByRole("navigation", { name: "Workspace" })
    const expected = navEntriesFor(BUILT_IN_ENTRIES, "sidebar", memberAccess, "workspace").filter(
      (entry) => entry.group !== "footer",
    )
    for (const label of labels(expected)) {
      expect(within(nav).getByRole("link", { name: label })).toBeDefined()
    }
  })

  test("the phone tab bar shows exactly the phone-tab entries, then More", async () => {
    const { getByRole } = await renderWithProviders(
      <SidebarProvider>
        <MobileTabBar me={member} />
      </SidebarProvider>,
      { route: "/", seed: (queryClient) => seedShell(queryClient) },
    )
    const nav = getByRole("navigation", { name: "Primary" })
    const tabs = within(nav)
      .getAllByRole("link")
      .map((link) => link.textContent)
    expect(tabs).toEqual(labels(navEntriesFor(BUILT_IN_ENTRIES, "phone-tab", memberAccess)))
    expect(within(nav).getByRole("button", { name: "More" })).toBeDefined()
  })

  test("the phone drawer shows the same views, Tags and Graph included", async () => {
    await renderWithProviders(
      <SidebarProvider>
        <MoreDrawer me={member} open onOpenChange={() => {}} />
      </SidebarProvider>,
      { route: "/", seed: (queryClient) => seedShell(queryClient) },
    )
    const drawer = await within(document.body).findByRole("dialog")
    const nav = within(drawer).getByRole("navigation", { name: "Workspace" })
    for (const label of ["Tags", "Graph", "Calendar", "My tasks"]) {
      expect(within(nav).getByRole("link", { name: label })).toBeDefined()
    }
  })

  test("the palette lists the palette entries, Tags and Graph included", async () => {
    const { dialog } = await renderPalette("/")
    const names = optionNames(dialog)
    const expected = navEntriesFor(BUILT_IN_ENTRIES, "palette", memberAccess).filter(
      (entry) => entry.group !== "project",
    )
    for (const label of labels(expected)) {
      expect(names.some((name) => name.startsWith(label))).toBe(true)
    }
    expect(names.some((name) => name.startsWith("Tags"))).toBe(true)
    expect(names.some((name) => name.startsWith("Graph"))).toBe(true)
  })

  test("admin entries are for owners and admins only", async () => {
    const asMember = await renderSidebar("/")
    expect(asMember.queryByRole("link", { name: "Admin" })).toBeNull()
    cleanup()
    const asAdmin = await renderSidebar("/", admin)
    expect(asAdmin.getByRole("link", { name: "Admin" }).getAttribute("href")).toBe("/admin")
    cleanup()

    const { dialog } = await renderPalette("/")
    expect(optionNames(dialog).some((name) => name.startsWith("Audit log"))).toBe(false)
  })

  test("project settings are for project managers only", async () => {
    const managed = await renderSidebar("/p/OPS/board")
    const opsViews = managed.getByRole("navigation", { name: "Project views" })
    expect(within(opsViews).getByRole("link", { name: "Settings" })).toBeDefined()
    cleanup()
    const other = await renderSidebar("/p/WEB/board")
    const webViews = other.getByRole("navigation", { name: "Project views" })
    expect(within(webViews).queryByRole("link", { name: "Settings" })).toBeNull()
    expect(within(webViews).getByRole("link", { name: "Board" }).getAttribute("href")).toBe(
      "/p/WEB/board",
    )
  })

  test("an entry registered at runtime appears in the sidebar and the palette until removed", async () => {
    const remove = registerNavigationEntry({
      id: "fake-mail",
      label: "Fake mail",
      icon: "mail",
      path: "/x/fake-mail",
    })
    try {
      const { getByRole } = await renderSidebar("/")
      const components = getByRole("list", { name: "Components" })
      expect(within(components).getByRole("link", { name: "Fake mail" }).getAttribute("href")).toBe(
        "/x/fake-mail",
      )
      cleanup()
      const { dialog } = await renderPalette("/")
      expect(optionNames(dialog)).toContain("Fake mail")
      cleanup()
    } finally {
      remove()
    }
    const { queryByRole } = await renderSidebar("/")
    expect(queryByRole("list", { name: "Components" })).toBeNull()
  })

  test("a runtime entry shows up in a sidebar that is already on screen", async () => {
    const { getByRole, findByRole } = await renderSidebar("/")
    let remove = () => {}
    act(() => {
      remove = registerNavigationEntry({
        id: "late",
        label: "Late page",
        icon: "unknown-icon",
        path: "/x/late",
      })
    })
    try {
      expect(await findByRole("link", { name: "Late page" })).toBeDefined()
    } finally {
      act(() => remove())
    }
    await waitFor(() =>
      expect(
        within(getByRole("navigation", { name: "Workspace" })).queryByText("Late page"),
      ).toBeNull(),
    )
  })

  test("runtime entries must stay inside the app and unknown icons fall back", () => {
    expect(() =>
      registerNavigationEntry({ id: "bad", label: "Bad", icon: "mail", path: "https://x.test" }),
    ).toThrow()
    expect(() =>
      registerNavigationEntry({ id: "bad", label: "Bad", icon: "mail", path: "//x.test" }),
    ).toThrow()
    expect(navIcon("not-an-icon")).toBe(Puzzle)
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
