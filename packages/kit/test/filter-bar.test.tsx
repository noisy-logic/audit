import { describe, expect, test } from "bun:test"
import { createSignal } from "solid-js"
import { FilterBar, type ActiveFilters } from "../src/filter-bar.tsx"
import { Pagination } from "../src/pagination.tsx"
import { focused, render, settle } from "./dom.ts"

const filters = [
  {
    id: "status",
    label: "Status",
    options: [
      { value: "open", label: "Open" },
      { value: "done", label: "Done" },
    ],
  },
  { id: "owner", label: "Owner", options: [{ value: "ana", label: "Ana" }] },
]

describe("FilterBar", () => {
  test("“Filter” adds a value from the keyboard; the pill names it and removes it", async () => {
    const [active, setActive] = createSignal<ActiveFilters>({})
    const { screen, user } = render(() => (
      <FilterBar
        search=""
        onSearchChange={() => {}}
        searchLabel="Search tasks"
        filters={filters}
        active={active()}
        onActiveChange={setActive}
      />
    ))
    expect(screen.getByRole("search")).toBeTruthy()
    screen.getByRole("button", { name: "Filter" }).focus()
    await user.keyboard("{Enter}")
    await settle()
    expect(focused()?.textContent).toBe("Status")
    await user.keyboard("{ArrowRight}")
    await settle()
    await user.keyboard("{Enter}")
    expect(active()).toEqual({ status: ["open"] })
    await user.keyboard("{Escape}{Escape}")
    await settle()
    const remove = screen.getByRole("button", { name: "Remove Status: Open" })
    await user.click(remove)
    expect(active()).toEqual({ status: [] })
  })

  test("a single-choice filter closes its menu on a pick, and the trigger stays ahead of the pills", async () => {
    const [active, setActive] = createSignal<ActiveFilters>({})
    const { screen, user } = render(() => (
      <FilterBar
        search=""
        onSearchChange={() => {}}
        searchLabel="Search tasks"
        filters={[{ ...filters[1]!, single: true }]}
        active={active()}
        onActiveChange={setActive}
      />
    ))
    const trigger = screen.getByRole("button", { name: "Filter" })
    await user.click(trigger)
    await settle()
    await user.click(screen.getByRole("menuitem", { name: "Owner" }))
    await settle()
    await user.click(screen.getByRole("menuitemradio", { name: "Ana" }))
    await settle()
    expect(active()).toEqual({ owner: ["ana"] })
    expect(screen.queryByRole("menu")).toBeNull()
    // The pill lands after the trigger, so the trigger under the pointer does not move.
    const pill = screen.getByRole("button", { name: "Remove Owner: Ana" })
    expect(trigger.compareDocumentPosition(pill) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  test("saved views are a segmented control", async () => {
    const [view, setView] = createSignal("all")
    const { screen, user } = render(() => (
      <FilterBar
        search=""
        onSearchChange={() => {}}
        searchLabel="Search"
        filters={[]}
        active={{}}
        onActiveChange={() => {}}
        views={{
          label: "Saved views",
          value: view(),
          onChange: setView,
          options: [
            { value: "all", label: "All" },
            { value: "mine", label: "Mine" },
          ],
        }}
      />
    ))
    await user.click(screen.getByRole("radio", { name: "Mine" }))
    expect(view()).toBe("mine")
  })
})

describe("Pagination", () => {
  test("marks the current page and moves with previous and next", async () => {
    const [page, setPage] = createSignal(2)
    const { screen, user } = render(() => (
      <Pagination page={page()} pageCount={5} onPageChange={setPage} shown={25} total={120} />
    ))
    expect(screen.getByRole("navigation", { name: "Pagination" })).toBeTruthy()
    expect(screen.getByRole("button", { name: "Page 2" }).getAttribute("aria-current")).toBe("page")
    expect(screen.getByText("Showing 25 of 120")).toBeTruthy()
    await user.click(screen.getByRole("button", { name: "Next page" }))
    expect(page()).toBe(3)
    await user.click(screen.getByRole("button", { name: "Page 5" }))
    expect(page()).toBe(5)
  })
})
