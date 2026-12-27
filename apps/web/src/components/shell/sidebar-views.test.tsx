import "../../../test/dom.ts"
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { serveApi } from "@audit/web-core/test/api"
import { renderWithProviders } from "../../../test/render.tsx"
import { channelsQuery } from "@audit/web-core/chat/queries"
import { quickFindQuery } from "@audit/web-core/search"
import { admin, member, seedShell } from "./fixtures.ts"
// Loaded after dom.ts registers the Lingui macro mock.
const { SidebarProvider } = await import("@audit/ui/sidebar.tsx")
const { AppSidebar } = await import("./app-sidebar.tsx")

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  serveApi(() => undefined)
})

afterEach(cleanup)

const renderSidebar = (
  route: string,
  options: { me?: typeof member; open?: boolean; inbox?: number } = {},
) =>
  renderWithProviders(
    <SidebarProvider defaultOpen={options.open ?? true}>
      <AppSidebar me={options.me ?? member} />
    </SidebarProvider>,
    { route, seed: (queryClient) => seedShell(queryClient, options.inbox ?? 0) },
  )

/** The navigation landmark of the view on screen, outside any view that is sliding away. */
const visibleNav = (name: string) =>
  within(document.body)
    .queryAllByRole("navigation", { name })
    .filter((nav) => nav.closest("[inert]") === null)

describe("sidebar view follows the URL", () => {
  test.each([
    ["/", "Workspace", "Home"],
    ["/docs/abc", "Workspace", "Docs"],
    ["/p/OPS/list", "Project views", "List"],
    ["/admin/members", "Admin console", "Members"],
    ["/settings/security", "Settings", "Security"],
  ])("%s shows the %s view with %s current", async (route, view, current) => {
    const { getByRole } = await renderSidebar(route, { me: admin })
    const nav = getByRole("navigation", { name: view })
    expect(within(nav).getByRole("link", { name: current }).getAttribute("aria-current")).toBe(
      "page",
    )
    for (const other of ["Workspace", "Project views", "Admin console", "Settings"]) {
      if (other !== view) expect(visibleNav(other)).toHaveLength(0)
    }
  })

  test("a navigation from anywhere switches the view; the old one is inert while it slides", async () => {
    const { router } = await renderSidebar("/")
    await act(() => router.navigate({ to: "/p/OPS/board" as never }))
    expect(visibleNav("Project views")).toHaveLength(1)
    const leaving = within(document.body).queryByRole("navigation", { name: "Workspace" })
    expect(leaving?.closest("[inert]")).toBeInstanceOf(HTMLElement)
    // Gone once it has slid out.
    await act(() => Bun.sleep(400))
    expect(within(document.body).queryByRole("navigation", { name: "Workspace" })).toBeNull()

    await act(() => router.history.back())
    await waitFor(() => expect(visibleNav("Workspace")).toHaveLength(1))
  })

  test("Back goes to the last workspace page visited", async () => {
    const { router, getByRole } = await renderSidebar("/docs")
    await act(() => router.navigate({ to: "/admin" as never }))
    const back = await waitFor(() => getByRole("link", { name: "Back to workspace" }))
    expect(back.getAttribute("href")).toBe("/docs")
  })

  test("opening a view from the sidebar moves focus into it; Back returns it", async () => {
    const { getByRole } = await renderSidebar("/")
    const project = within(getByRole("list", { name: "Projects" })).getByRole("link", {
      name: "Operations",
    })
    project.focus()
    fireEvent.keyDown(project, { key: "Enter" })
    fireEvent.click(project)
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Board"))

    const back = getByRole("link", { name: "Back to workspace" })
    fireEvent.keyDown(back, { key: "Enter" })
    fireEvent.click(back)
    await waitFor(() => expect(document.activeElement?.textContent).toContain("Operations"))
  })
})

describe("collapsed rail", () => {
  test("every item keeps its name and badge, and shows it in a tooltip", async () => {
    const { container, getByRole } = await renderSidebar("/", { open: false, inbox: 3 })
    expect(container.querySelector("[data-sidebar]")?.hasAttribute("data-collapsed")).toBe(true)

    const nav = getByRole("navigation", { name: "Workspace" })
    for (const link of within(nav).getAllByRole("link")) {
      expect((link.textContent ?? "").trim()).not.toBe("")
    }
    const inbox = within(nav).getByRole("link", { name: /^Inbox/ })
    expect(inbox.textContent).toContain("3 unread notifications")
    // The groups keep their names for screen readers.
    expect(getByRole("list", { name: "Knowledge" })).toBeDefined()

    await userEvent.hover(inbox)
    expect(await within(document.body).findByText("Inbox (3 unread notifications)")).toBeDefined()
  })

  test("expanded, the same items show no tooltip", async () => {
    const { getByRole } = await renderSidebar("/", { inbox: 3 })
    const inbox = within(getByRole("navigation", { name: "Workspace" })).getByRole("link", {
      name: /^Inbox/,
    })
    await userEvent.hover(inbox)
    await Bun.sleep(50)
    expect(within(document.body).queryByText("Inbox (3 unread notifications)")).toBeNull()
  })
})

describe("recents", () => {
  test("a direct message, which has no name, shows the people in it", async () => {
    const dm = "00000000-0000-4000-8000-0000000000d1"
    await renderWithProviders(
      <SidebarProvider defaultOpen>
        <AppSidebar me={member} />
      </SidebarProvider>,
      {
        route: "/",
        seed: (queryClient) => {
          seedShell(queryClient)
          queryClient.setQueryData(channelsQuery.queryKey, [
            { id: dm, kind: "dm", name: "", people: [{ id: "u2", name: "Grace Hopper" }] },
          ] as never)
          queryClient.setQueryData(quickFindQuery("").queryKey, [
            { entityId: dm, type: "channel", title: "", url: `/c/${dm}`, projectId: null },
          ] as never)
        },
      },
    )
    const recents = within(document.body).getByRole("list", { name: "Recents" })
    expect(within(recents).getByRole("link", { name: "Grace Hopper" })).toBeDefined()
  })
})
