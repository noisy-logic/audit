import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react"
import {
  type CalendarDragOptions,
  createCalendarDrag,
  type DragState,
} from "@audit/web-core/calendar/drag"
import { useStore } from "../../lib/use-store.ts"

/** The calendar grids' pointer handling (`createCalendarDrag`) for a React grid. */
export function useCalendarDrag(options: CalendarDragOptions) {
  // Read on every event: the grid passes new callbacks each render.
  const latest = useRef(options)
  latest.current = options
  const [controller] = useState(() =>
    createCalendarDrag({
      locate: (x, y) => latest.current.locate(x, y),
      onDone: (state, element) => latest.current.onDone(state, element),
      canMove: (entryId) => latest.current.canMove(entryId),
    }),
  )
  const drag: DragState | null = useStore(controller.state)
  return {
    drag,
    handlers: {
      onPointerDown: (event: ReactPointerEvent<HTMLElement>) => controller.pointerDown(event),
      onPointerMove: (event: ReactPointerEvent<HTMLElement>) => controller.pointerMove(event),
      onPointerUp: (event: ReactPointerEvent<HTMLElement>) => controller.pointerUp(event),
      onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => controller.pointerCancel(event),
    },
  }
}
