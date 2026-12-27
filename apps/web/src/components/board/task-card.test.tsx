import "../../../test/dom.ts"
import { afterEach, describe, expect, test } from "bun:test"
import { cleanup, fireEvent, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import type { BoardId, ColumnId, ProjectId, TaskId } from "@audit/domain/ids"
import type { TaskCard as TaskCardModel } from "@audit/domain/tasks/schema"
import { renderWithProviders } from "../../../test/render.tsx"
import { allDayInstant, localDate } from "@audit/web-core/calendar/calendar"
import { keys } from "@audit/web-core/queries"
// Loaded after dom.ts registers the Lingui macro mock; static imports evaluate too early.
const { SortableTaskCard } = await import("./task-card.tsx")

const card: TaskCardModel = {
  id: "task-1" as TaskId,
  key: "OPS-1",
  projectId: "project-1" as ProjectId,
  projectKey: "OPS",
  boardId: "board-1" as BoardId,
  columnId: "col-1" as ColumnId,
  columnCategory: "todo",
  title: "Fix login",
  priority: "none",
  position: "a",
  assignees: [],
  labels: [],
  tags: [],
  parentId: null,
  startAt: null,
  dueAt: null,
  estimate: null,
  completedAt: null,
  subtaskCount: 0,
  subtasksDone: 0,
  commentCount: 0,
  version: 1,
  updatedAt: new Date(0),
}

const columns = [
  { id: "col-1" as ColumnId, name: "To do" },
  { id: "col-2" as ColumnId, name: "In progress" },
]

const Card = ({ dueAt = null }: { readonly dueAt?: Date | null }) => (
  <SortableTaskCard
    card={{ ...card, dueAt }}
    columnId="col-1"
    columns={columns}
    labels={new Map()}
    members={new Map()}
    selected={false}
    selecting={false}
    reduced
    onFocus={() => {}}
    onToggle={() => {}}
    onOpen={() => {}}
  />
)

const page = () => within(document.body)

afterEach(cleanup)

describe("SortableTaskCard actions", () => {
  test("right-click on a card opens a menu offering Move to", async () => {
    await renderWithProviders(<Card />)
    fireEvent.contextMenu(page().getByRole("button", { name: "Fix login" }))
    const menu = await page().findByRole("menu")
    expect(within(menu).getByRole("menuitem", { name: /Move to/ })).toBeTruthy()
  })

  test("the visible actions button opens the same menu", async () => {
    await renderWithProviders(<Card />)
    await userEvent.click(page().getByRole("button", { name: /Actions for OPS-1/ }))
    const menu = await page().findByRole("menu")
    expect(within(menu).getByRole("menuitem", { name: /Move to/ })).toBeTruthy()
  })
})

describe("the due date on a card", () => {
  /** Renders a card due on `day` for a person whose profile zone is `timezone`. */
  const renderDue = (day: string, timezone: string) =>
    renderWithProviders(<Card dueAt={allDayInstant(day)} />, {
      seed: (queryClient) => queryClient.setQueryData(keys.session, { timezone }),
    })

  const dueText = () => document.querySelector("time")?.textContent

  // Far west and far east of UTC: the stored UTC midnight is the evening before, or mid-morning.
  for (const timezone of ["Pacific/Pago_Pago", "Pacific/Kiritimati"]) {
    test(`shows the day it is due and is not overdue on that day in ${timezone}`, async () => {
      const today = localDate(new Date(), timezone)
      await renderDue(today, timezone)
      const [year, month, date] = today.split("-").map(Number)
      const expected = new Intl.DateTimeFormat("en", { month: "short", day: "numeric" }).format(
        new Date(Date.UTC(year ?? 2026, (month ?? 1) - 1, date ?? 1, 12)),
      )
      expect(dueText()).toBe(expected)
      expect(page().queryByText("Overdue")).toBeNull()
    })

    test(`is overdue from the next day in ${timezone}`, async () => {
      const yesterday = new Date(Date.parse(`${localDate(new Date(), timezone)}T00:00:00Z`) - 864e5)
      await renderDue(yesterday.toISOString().slice(0, 10), timezone)
      expect(page().getByText("Overdue")).toBeDefined()
    })
  }
})
