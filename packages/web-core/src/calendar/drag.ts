import { createStore, type Readable } from "../store.ts"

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

/** What the drag reads of a pointer event on the grid, native or an interface's own wrapper. */
export interface GridPointerEvent {
  readonly button: number
  readonly ctrlKey: boolean
  readonly metaKey: boolean
  readonly target: EventTarget | null
  /** The grid the handlers are on. */
  readonly currentTarget: HTMLElement
  readonly clientX: number
  readonly clientY: number
  readonly pointerType: string
  readonly pointerId: number
  readonly timeStamp: number
  readonly preventDefault: () => void
}

export interface CalendarDragOptions {
  /** Maps a pointer to a day and minute. */
  readonly locate: (clientX: number, clientY: number) => DragPoint
  /** Gets the final state, with `moved: false` for a click, and the entry's element if any. */
  readonly onDone: (state: DragState, element: HTMLElement | null) => void
  readonly canMove: (entryId: string) => boolean
}

export interface CalendarDrag {
  /** The drag under way, `null` between drags. */
  readonly state: Readable<DragState | null>
  readonly pointerDown: (event: GridPointerEvent) => void
  readonly pointerMove: (event: GridPointerEvent) => void
  readonly pointerUp: (event: GridPointerEvent) => void
  readonly pointerCancel: (event: GridPointerEvent) => void
  /** Replaces the options, for the events after this. */
  readonly update: (next: CalendarDragOptions) => void
}

/**
 * Pointer handling shared by the calendar grids. A press on empty space starts a create drag, on an
 * entry (`data-entry`) a move, on its handle (`data-resize`) a resize. Mouse and pen drag; touch
 * keeps scrolling, so a tap only clicks and a long press is left to the context menu.
 */
export const createCalendarDrag = (initial: CalendarDragOptions): CalendarDrag => {
  let options = initial
  const drag = createStore<DragState | null>(null)
  let start: { x: number; y: number; at: number; element: HTMLElement | null } | null = null

  const finish = (event: GridPointerEvent, cancelled: boolean) => {
    const state = drag.get()
    if (state === null) return
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    const element = start?.element ?? null
    const longPress =
      event.pointerType === "touch" && start !== null && event.timeStamp - start.at >= LONG_PRESS_MS
    start = null
    drag.set(null)
    if (!cancelled && !longPress) options.onDone(state, element)
  }

  return {
    state: drag,
    pointerDown: (event) => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey) return
      const target = event.target as HTMLElement
      // Interfaces pass events from portals (context menus, popovers, dialogs opened from a chip)
      // up to the grid; a press there is not on the grid and must not start creating an event.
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
      const point = options.locate(event.clientX, event.clientY)
      start = { x: event.clientX, y: event.clientY, at: event.timeStamp, element: chip ?? null }
      if (!touch) {
        event.currentTarget.setPointerCapture(event.pointerId)
        // No text selection while dragging.
        event.preventDefault()
      }
      drag.set({ mode, entryId, origin: point, current: point, moved: false })
    },
    pointerMove: (event) => {
      const state = drag.get()
      if (state === null || start === null || event.pointerType === "touch") return
      const moved =
        state.moved || Math.hypot(event.clientX - start.x, event.clientY - start.y) > DRAG_THRESHOLD
      if (!moved) return
      if (state.entryId !== undefined && !options.canMove(state.entryId)) return
      const current = options.locate(event.clientX, event.clientY)
      if (
        !state.moved ||
        current.day !== state.current.day ||
        current.minute !== state.current.minute
      ) {
        drag.set({ ...state, current, moved: true })
      }
    },
    pointerUp: (event) => finish(event, false),
    pointerCancel: (event) => finish(event, true),
    update: (next) => {
      options = next
    },
  }
}
