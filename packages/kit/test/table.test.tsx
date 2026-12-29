import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { createSignal } from "solid-js"
import { DataTable, type Column, type Sort } from "../src/table.tsx"
import { expectFocus, focused, render, settle } from "./dom.ts"

type Row = { id: string; title: string; points: number }
const rows: ReadonlyArray<Row> = [
  { id: "1", title: "Pricing table", points: 3 },
  { id: "2", title: "Redirects", points: 1 },
]
const columns: ReadonlyArray<Column<Row>> = [
  { id: "title", header: "Task", sortable: true, cell: (row) => row.title },
  { id: "points", header: "Points", align: "end", cell: (row) => row.points },
]

describe("DataTable", () => {
  test("sort buttons in the headers set aria-sort and flip the direction", async () => {
    const [sort, setSort] = createSignal<Sort>({ column: "title", direction: "ascending" })
    const { screen, user } = render(() => (
      <DataTable
        label="Tasks"
        columns={columns}
        rows={rows}
        rowId={(row) => row.id}
        rowLabel={(row) => row.title}
        sort={sort()}
        onSortChange={setSort}
      />
    ))
    expect(screen.getByRole("table", { name: "Tasks" })).toBeTruthy()
    const header = screen.getByRole("columnheader", { name: /Task/ })
    expect(header.getAttribute("aria-sort")).toBe("ascending")
    expect(screen.getByRole("columnheader", { name: "Points" }).hasAttribute("aria-sort")).toBe(
      false,
    )
    await user.tab()
    expectFocus(screen.getByRole("button", { name: "Task" }))
    await user.keyboard("{Enter}")
    expect(sort().direction).toBe("descending")
    expect(header.getAttribute("aria-sort")).toBe("descending")
  })

  test("selection: one checkbox per row named after it, and a select-all that becomes mixed", async () => {
    const [selected, setSelected] = createSignal<Set<string>>(new Set())
    const { screen, user } = render(() => (
      <DataTable
        label="Tasks"
        columns={columns}
        rows={rows}
        rowId={(row) => row.id}
        rowLabel={(row) => row.title}
        selected={selected()}
        onSelectedChange={setSelected}
      />
    ))
    await user.click(screen.getByRole("checkbox", { name: "Select Redirects" }))
    expect([...selected()]).toEqual(["2"])
    const all = screen.getByRole("checkbox", { name: "Select all rows" }) as HTMLInputElement
    expect(all.indeterminate).toBe(true)
    await user.click(all)
    expect([...selected()].toSorted()).toEqual(["1", "2"])
    expect(screen.getAllByRole("row")[2]?.hasAttribute("data-selected")).toBe(true)
  })

  test("each row's menu opens from the keyboard and is named after the row", async () => {
    const ran: Array<string> = []
    const { screen, user } = render(() => (
      <DataTable
        label="Tasks"
        columns={columns}
        rows={rows}
        rowId={(row) => row.id}
        rowLabel={(row) => row.title}
        rowMenu={(row) => [{ label: "Delete", onSelect: () => ran.push(row.id) }]}
      />
    ))
    const button = screen.getByRole("button", { name: "More actions: Redirects" })
    button.focus()
    await user.keyboard("{Enter}")
    await settle()
    expect(focused()?.textContent).toBe("Delete")
    await user.keyboard("{Enter}")
    expect(ran).toEqual(["2"])
  })

  test("a row whose data changes keeps its open menu, and its menu acts on the new data", async () => {
    const [current, setCurrent] = createSignal(rows)
    const chosen: Array<Row> = []
    const { screen, user } = render(() => (
      <DataTable
        label="Tasks"
        columns={columns}
        rows={current()}
        rowId={(row) => row.id}
        rowLabel={(row) => row.title}
        rowMenu={(row) => [{ label: "Archive", onSelect: () => chosen.push(row) }]}
      />
    ))
    await user.click(screen.getByRole("button", { name: "More actions: Redirects" }))
    await settle()
    // Someone else changes the task, and another one comes in above it.
    setCurrent([
      { id: "3", title: "New one", points: 2 },
      { id: "2", title: "Redirects", points: 8 },
    ])
    await settle()
    expect(screen.getByRole("cell", { name: "8", hidden: true })).toBeTruthy()
    await user.click(screen.getByRole("menuitem", { name: "Archive" }))
    expect(chosen).toEqual([{ id: "2", title: "Redirects", points: 8 }])
  })

  test("loading is busy with skeleton rows; no rows shows the empty state", () => {
    const { screen } = render(() => (
      <>
        <DataTable
          label="Loading"
          columns={columns}
          rows={undefined}
          rowId={(row) => row.id}
          rowLabel={(row) => row.title}
        />
        <DataTable
          label="Empty"
          columns={columns}
          rows={[]}
          rowId={(row) => row.id}
          rowLabel={(row) => row.title}
          empty={<p>No tasks match</p>}
        />
      </>
    ))
    expect(screen.getByRole("table", { name: "Loading" }).getAttribute("aria-busy")).toBe("true")
    expect(screen.getByText("No tasks match")).toBeTruthy()
  })
})

const stacked = () => (
  <DataTable
    label="Tasks"
    phone="stack"
    columns={columns}
    rows={rows}
    rowId={(row) => row.id}
    rowLabel={(row) => row.title}
  />
)

describe("DataTable on phones", () => {
  let media: { mockRestore: () => void } | undefined
  /** The window as wide as a phone (`true`) or wider. */
  const asPhone = (phone: boolean) => {
    media?.mockRestore()
    media = spyOn(window, "matchMedia").mockImplementation(
      (query) =>
        ({
          matches: phone && query.includes("max-width"),
          media: query,
          addEventListener: () => {},
          removeEventListener: () => {},
        }) as unknown as MediaQueryList,
    )
  }
  afterEach(() => media?.mockRestore())

  test("a stacked table draws one layout: the table from 768 px, the list below", () => {
    asPhone(false)
    const wide = render(stacked)
    expect(wide.screen.getByRole("table", { name: "Tasks" })).toBeTruthy()
    expect(wide.screen.queryByRole("list", { name: "Tasks" })).toBeNull()
    asPhone(true)
    const narrow = render(stacked)
    expect(narrow.screen.getByRole("list", { name: "Tasks" })).toBeTruthy()
    expect(narrow.screen.queryByRole("table")).toBeNull()
  })

  test("a stacked table also lists each row as key and title, then its other values; labelled ones say what they are", () => {
    asPhone(true)
    type Task = {
      id: string
      ref: string
      title: string
      status: string
      points: number
      hidden: string
    }
    const tasks: ReadonlyArray<Task> = [
      {
        id: "1",
        ref: "web#128",
        title: "Pricing table",
        status: "In progress",
        points: 3,
        hidden: "secret",
      },
    ]
    // A header read from a signal makes the inline array a getter, as in a translated app.
    const [keyHeader] = createSignal("Key")
    const { screen } = render(() => (
      <DataTable
        label="Tasks"
        phone="stack"
        rows={tasks}
        rowId={(task) => task.id}
        rowLabel={(task) => task.ref}
        columns={[
          { id: "key", header: keyHeader(), kind: "key", cell: (task) => task.ref },
          { id: "title", header: "Task", cell: (task) => task.title },
          { id: "status", header: "Status", cell: (task) => task.status },
          { id: "points", header: "Points", phone: "labelled", cell: (task) => task.points },
          { id: "hidden", header: "Hidden", phone: "hidden", cell: (task) => task.hidden },
        ]}
      />
    ))
    const item = screen.getByRole("list", { name: "Tasks" }).querySelector("li")
    expect(item?.querySelector("p")?.textContent).toBe("web#128Pricing table")
    // Columns written inline are new objects on every read: key and title still show once.
    expect(item?.textContent?.split("Pricing table").length).toBe(2)
    expect(item?.textContent?.split("web#128").length).toBe(2)
    expect(item?.textContent).toContain("In progress")
    expect(item?.textContent).toContain("Points3")
    expect(item?.textContent).not.toContain("secret")
  })
})
