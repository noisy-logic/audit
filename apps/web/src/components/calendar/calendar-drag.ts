import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react"

/** Pixels a pointer must travel before a press turns into a drag. */
const DRAG_THRESHOLD = 4
/**
 * A touch held this long is a long press: it opens the entry's context menu (Base UI waits 500 ms),
 * so lifting the finger afterwards must not also open the entry or start a new event.
 */
const LONG_PRESS_MS = 450

export interface DragPoint {
  /** Day column under the pointer, clamped to the grid. */
  readonly day: number
  /** Minutes after midnight under the pointer (time grids only; 0 elsewhere). */
  readonly minute: number
}

export interface DragState {
  readonly mode: "create" | "move" | "resize"
  /** The entry being moved or resized; undefined while creating. */
  readonly entryId: string | undefined
  readonly origin: DragPoint
  readonly current: DragPoint
  /** The pointer travelled past the threshold: this is a drag, not a click. */
  readonly moved: boolean
}

/**
 * Pointer handling shared by the calendar grids. A press on empty space starts a create drag, on an
 * entry (`data-entry`) a move, on its handle (`data-resize`) a resize. Mouse and pen drag; touch
 * keeps scrolling, so a tap only clicks and a long press is left to the context menu. `locate`
 * maps a pointer to a day and minute; `onDone` gets the final state, with `moved: false` for a
 * click.
 */
export function useCalendarDrag({
  locate,
  onDone,
  canMove,
}: {
  readonly locate: (clientX: number, clientY: number) => DragPoint
  readonly onDone: (state: DragState, element: HTMLElement | null) => void
  readonly canMove: (entryId: string) => boolean
}) {
  const [drag, setDrag] = useState<DragState | null>(null)
  const start = useRef<{
    x: number
    y: number
    at: number
    element: HTMLElement | null
  } | null>(null)

  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey) return
    const target = event.target as HTMLElement
    // React passes events from portals (context menus, popovers, dialogs opened from a chip) up to
    // the grid; a press there is not on the grid and must not start creating an event.
    if (!event.currentTarget.contains(target)) return
    // Buttons inside the grid ("+2 more", day numbers) keep their own clicks.
    if (target.closest("button:not([data-entry]), a") !== null) return
    const chip = target.closest<HTMLElement>("[data-entry]")
    const entryId = chip?.dataset["entry"]
    const touch = event.pointerType === "touch"
    const mode: DragState["mode"] =
      entryId === undefined
        ? "create"
        : target.closest("[data-resize]") !== null
          ? "resize"
          : "move"
    const point = locate(event.clientX, event.clientY)
    start.current = {
      x: event.clientX,
      y: event.clientY,
      at: event.timeStamp,
      element: chip ?? null,
    }
    if (!touch) {
      event.currentTarget.setPointerCapture(event.pointerId)
      // No text selection while dragging.
      event.preventDefault()
    }
    setDrag({ mode, entryId, origin: point, current: point, moved: false })
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    if (drag === null || start.current === null || event.pointerType === "touch") return
    const moved =
      drag.moved ||
      Math.hypot(event.clientX - start.current.x, event.clientY - start.current.y) > DRAG_THRESHOLD
    if (!moved) return
    if (drag.entryId !== undefined && !canMove(drag.entryId)) return
    const current = locate(event.clientX, event.clientY)
    if (!drag.moved || current.day !== drag.current.day || current.minute !== drag.current.minute) {
      setDrag({ ...drag, current, moved: true })
    }
  }

  const finish = (event: ReactPointerEvent<HTMLElement>, cancelled: boolean) => {
    if (drag === null) return
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    const element = start.current?.element ?? null
    const longPress =
      event.pointerType === "touch" &&
      start.current !== null &&
      event.timeStamp - start.current.at >= LONG_PRESS_MS
    start.current = null
    setDrag(null)
    if (!cancelled && !longPress) onDone(drag, element)
  }

  return {
    drag,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: (event: ReactPointerEvent<HTMLElement>) => finish(event, false),
      onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => finish(event, true),
    },
  }
}
