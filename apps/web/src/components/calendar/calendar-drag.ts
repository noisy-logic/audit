import { useEffect, useState, type PointerEvent as ReactPointerEvent } from "react"
import {
  type CalendarDragOptions,
  createCalendarDrag,
  type DragState,
} from "@audit/web-core/calendar/drag"
import { useStore } from "../../lib/use-store.ts"

/** The calendar grids' pointer handling (`createCalendarDrag`) for a React grid. */
export function useCalendarDrag(options: CalendarDragOptions) {
  const [controller] = useState(() => createCalendarDrag(options))
  // The grid passes new callbacks each render; the next event uses them.
  useEffect(() => controller.update(options))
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
