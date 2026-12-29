/**
 * Dragging in the explorer: a press that moves 4 px becomes a drag of the selection (or the row
 * alone); hovering a closed folder opens it, the list scrolls near its edges, and the drop moves
 * the items (`dropPlan` in `web-core/docs/explorer-keys`).
 */
import {
  autoScrollStep,
  dragItems,
  dropPlacement,
  dropPlan,
  hoverStep,
  type DragHover,
  type DropPlacement,
  type TreeSelection,
  type TreeView,
} from "@audit/web-core/docs/explorer-keys"
import type { MovePlan } from "@audit/web-core/docs/tree-edits"
import type { TreeRow } from "@audit/web-core/docs/tree"
import { createSignal, onCleanup, type Accessor } from "solid-js"

export const createTreeDrag = (options: {
  readonly view: () => TreeView | undefined
  readonly rows: Accessor<ReadonlyArray<TreeRow>>
  readonly indexOf: Accessor<ReadonlyMap<string, number>>
  readonly selection: Accessor<TreeSelection>
  readonly scroller: () => HTMLElement | undefined
  /** Whether a press may start a drag now (the person may write, no filter is typed). */
  readonly enabled: () => boolean
  readonly expand: (id: string) => void
  readonly move: (plan: MovePlan, count: number) => void
}) => {
  const [drop, setDrop] = createSignal<{ id: string; placement: DropPlacement }>()
  const [dragging, setDragging] = createSignal<ReadonlyArray<string>>()
  let press: { id: string; x: number; y: number } | undefined
  let hover: DragHover | null = null
  let swallowClick = false

  const rowAt = (x: number, y: number) => {
    const element = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-row-id]")
    if (element === null || element === undefined || options.scroller()?.contains(element) !== true)
      return
    const id = element.dataset.rowId
    const index = id === undefined ? undefined : options.indexOf().get(id)
    if (id === undefined || index === undefined) return
    const box = element.getBoundingClientRect()
    return { row: options.rows()[index]!, fraction: (y - box.top) / box.height }
  }

  const onMove = (event: PointerEvent) => {
    if (press === undefined) return
    const current = options.view()
    if (current === undefined) return
    if (dragging() === undefined) {
      if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < 4) return
      setDragging(dragItems(current, options.selection(), press.id))
    }
    const at = rowAt(event.clientX, event.clientY)
    const placement = at === undefined ? null : dropPlacement(at.row.item, at.fraction)
    setDrop(at === undefined || placement === null ? undefined : { id: at.row.item.id, placement })
    const step = hoverStep(hover, at?.row, placement, event.timeStamp)
    hover = step.hover
    if (step.expand !== undefined) options.expand(step.expand)
    const scroller = options.scroller()
    if (scroller !== undefined) {
      const box = scroller.getBoundingClientRect()
      scroller.scrollTop += autoScrollStep(event.clientY, box.top, box.bottom)
    }
  }

  const stop = () => {
    window.removeEventListener("pointermove", onMove)
    window.removeEventListener("pointerup", endDrag)
    window.removeEventListener("pointercancel", endDrag)
  }

  function endDrag(event: PointerEvent) {
    const moving = dragging()
    const target = drop()
    const current = options.view()
    press = undefined
    hover = null
    setDragging(undefined)
    setDrop(undefined)
    stop()
    if (moving === undefined) return
    swallowClick = true
    setTimeout(() => (swallowClick = false), 0)
    if (event.type === "pointercancel" || target === undefined || current === undefined) return
    const plan = dropPlan(current, moving, target.id, target.placement)
    if (plan !== undefined) options.move(plan, moving.length)
  }

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0 || !options.enabled()) return
    if (!(event.target instanceof Element) || event.target.closest("button, input") !== null) return
    const id = event.target.closest<HTMLElement>("[data-row-id]")?.dataset.rowId
    if (id === undefined) return
    press = { id, x: event.clientX, y: event.clientY }
    window.addEventListener("pointermove", onMove)
    window.addEventListener("pointerup", endDrag)
    window.addEventListener("pointercancel", endDrag)
  }
  onCleanup(stop)

  return {
    drop,
    dragging,
    onPointerDown,
    /** The click that ends a drag is not a click on the row. */
    swallowsClick: () => swallowClick,
  }
}
