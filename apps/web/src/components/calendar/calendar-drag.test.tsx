import "../../../test/dom.ts"
import { afterEach, describe, expect, test } from "bun:test"
import { cleanup, fireEvent, render } from "@testing-library/react"
import { createPortal } from "react-dom"
import type { DragState } from "@audit/web-core/calendar/drag"
import { useCalendarDrag } from "./calendar-drag.ts"

afterEach(cleanup)

/** A grid with the drag handlers and, like a chip's context menu, a menu item in a portal. */
function Grid({ onDone }: { readonly onDone: (state: DragState) => void }) {
  const { handlers } = useCalendarDrag({
    locate: () => ({ day: 0, minute: 0 }),
    onDone,
    canMove: () => true,
  })
  return (
    <div data-testid="grid" {...handlers}>
      {createPortal(<div role="menuitem">Delete</div>, document.body)}
    </div>
  )
}

describe("the calendar grid's pointer handling", () => {
  test("a press on an overlay opened from the grid does not start a new event", () => {
    const done: DragState[] = []
    const view = render(<Grid onDone={(state) => done.push(state)} />)
    const item = view.getByRole("menuitem")
    fireEvent.pointerDown(item, { button: 0, pointerId: 1, pointerType: "mouse" })
    fireEvent.pointerUp(item, { button: 0, pointerId: 1, pointerType: "mouse" })
    expect(done).toEqual([])
  })

  test("a long touch press, which opens the entry's menu, neither opens the entry nor creates", async () => {
    const done: DragState[] = []
    const view = render(<Grid onDone={(state) => done.push(state)} />)
    const grid = view.getByTestId("grid")
    fireEvent.pointerDown(grid, { button: 0, pointerId: 1, pointerType: "touch" })
    await Bun.sleep(500)
    fireEvent.pointerUp(grid, { button: 0, pointerId: 1, pointerType: "touch" })
    expect(done).toEqual([])

    // A tap still clicks.
    fireEvent.pointerDown(grid, { button: 0, pointerId: 2, pointerType: "touch" })
    fireEvent.pointerUp(grid, { button: 0, pointerId: 2, pointerType: "touch" })
    expect(done.map((state) => state.mode)).toEqual(["create"])
  })

  test("a press on the grid itself still does", () => {
    const done: DragState[] = []
    const view = render(<Grid onDone={(state) => done.push(state)} />)
    const grid = view.getByTestId("grid")
    fireEvent.pointerDown(grid, { button: 0, pointerId: 1, pointerType: "mouse" })
    fireEvent.pointerUp(grid, { button: 0, pointerId: 1, pointerType: "mouse" })
    expect(done.map((state) => state.mode)).toEqual(["create"])
  })
})
