import { afterEach, describe, expect, mock, spyOn, test } from "bun:test"
import House from "lucide-solid/icons/house"
import { createSignal } from "solid-js"
import {
  Sidebar,
  SidebarCollapse,
  SidebarContent,
  SidebarGroup,
  SidebarItem,
  SidebarSubItem,
} from "../src/sidebar.tsx"
import { render } from "./dom.ts"

// The fake window size below would otherwise reach the test files that run after this one.
afterEach(() => {
  mock.restore()
})

const setup = () => {
  const [collapsed, setCollapsed] = createSignal(false)
  const [open, setOpen] = createSignal(false)
  const [mobile, setMobile] = createSignal(false)
  const view = render(() => (
    <Sidebar
      label="Main"
      header={<span>Northwind</span>}
      footer={<SidebarCollapse />}
      collapsed={collapsed()}
      onCollapsedChange={setCollapsed}
      mobileOpen={mobile()}
      onMobileOpenChange={setMobile}
    >
      <SidebarContent>
        <SidebarGroup label="Work" first>
          <SidebarItem
            label="Home"
            icon={House}
            href="#home"
            current
            badge={3}
            badgeLabel="3 unread"
          />
          <SidebarItem label="Board" open={open()} onOpenChange={setOpen}>
            <SidebarSubItem label="Website" href="#web" />
          </SidebarItem>
        </SidebarGroup>
      </SidebarContent>
    </Sidebar>
  ))
  return { ...view, collapsed, open }
}

describe("Sidebar", () => {
  test("rows are links or disclosure buttons; the current page is marked", async () => {
    const { screen, user, open } = setup()
    // No landmark of its own: the views the app puts in it are the navigation landmarks.
    expect(screen.queryByRole("navigation")).toBeNull()
    expect(screen.getByRole("group", { name: "Work" })).toBeTruthy()
    expect(screen.getByRole("link", { name: "Home, 3 unread" }).getAttribute("aria-current")).toBe(
      "page",
    )
    const board = screen.getByRole("button", { name: "Board" })
    expect(board.getAttribute("aria-expanded")).toBe("false")
    board.focus()
    await user.keyboard("{Enter}")
    expect(open()).toBe(true)
    expect(board.getAttribute("aria-expanded")).toBe("true")
    expect(document.getElementById(board.getAttribute("aria-controls") ?? "")?.textContent).toBe(
      "Website",
    )
  })

  test("Ctrl+\\ and the footer button collapse it to the rail, where labels stay readable", async () => {
    const { screen, user, collapsed } = setup()
    spyOn(window, "matchMedia").mockImplementation(
      (query) => ({ matches: query.includes("min-width"), media: query }) as MediaQueryList,
    )
    await user.keyboard("{Control>}\\{/Control}")
    expect(collapsed()).toBe(true)
    expect(screen.getByRole("link", { name: /Home/ }).textContent).toContain("Home")
    await user.click(screen.getByRole("button", { name: "Expand sidebar" }))
    expect(collapsed()).toBe(false)
  })
})
