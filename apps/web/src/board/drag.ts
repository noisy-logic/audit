/**
 * Moving cards on the board by mouse, touch and keyboard. The cards never leave their place while
 * they are carried: a floating copy follows the pointer, a line shows where they will land, and
 * the board moves them once they are dropped, so nothing jumps under the pointer. Near an edge
 * the board and the column scroll by themselves. Several selected cards travel together and land
 * at the end of the column.
 *
 * Keyboard: Space or Enter on a card's grip lifts it, the arrows move it (Left and Right between
 * columns, Up and Down within one), Space or Enter drops it, Escape puts it back. Every step is
 * announced.
 */
import { announce } from "@audit/web-core/announce"
import { t } from "@lingui/core/macro"
import { createSignal, onCleanup, type Accessor } from "solid-js"

/** Where carried cards would land: a column, before a card of it (`null`: at its end). */
export interface Over {
  readonly column: string
  readonly before: string | null
}

export interface DragState {
  /** The carried cards, the one picked up first. */
  readonly ids: ReadonlyArray<string>
  readonly mode: "pointer" | "keyboard"
  readonly over: Over | null
}

/** A column's geometry, for finding the place under the pointer. */
export interface ColumnHandle {
  readonly section: HTMLElement
  readonly scroller: HTMLElement
  /** Every card of the column in order, with its top and bottom inside the scroll area. */
  readonly items: () => ReadonlyArray<{
    readonly id: string
    readonly start: number
    readonly end: number
  }>
}

export interface BoardDragOptions {
  /** The columns' card ids in order; collapsed columns are left out of keyboard steps. */
  readonly lanes: Accessor<Readonly<Record<string, ReadonlyArray<string>>>>
  readonly collapsed: Accessor<ReadonlySet<string>>
  readonly selected: Accessor<ReadonlySet<string>>
  readonly columnName: (id: string) => string
  /** How many cards a column holds, the ones not loaded yet included. */
  readonly columnSize: (id: string) => number
  readonly taskName: (id: string) => string
  /** The board's horizontal scroll area. */
  readonly board: () => HTMLElement | undefined
  readonly drop: (ids: ReadonlyArray<string>, over: Over, mode: DragState["mode"]) => void
}

/** Pixels the pointer moves before a press on a card becomes a drag. */
const START_DISTANCE = 5
/** How long a finger rests on a card before it lifts (a quick swipe scrolls instead). */
const TOUCH_HOLD_MS = 300
/** How far below the pointer the copy hangs, so the landing line above it stays in sight. */
const HANG = 8
/** Width of the band along an edge that scrolls while a card is carried there. */
const EDGE = 56
const MAX_SPEED = 18

const laneOf = (lanes: Readonly<Record<string, ReadonlyArray<string>>>, id: string) =>
  Object.keys(lanes).find((column) => lanes[column]?.includes(id))

export interface BoardDrag {
  readonly state: Accessor<DragState | null>
  /** A press on a card (`card`: its list item; `fromGrip`: on its grip). */
  readonly press: (event: PointerEvent, id: string, card: HTMLElement, fromGrip: boolean) => void
  /** Keys on a card's grip: lift, move, drop, cancel. Returns whether the key was used. */
  readonly gripKey: (event: KeyboardEvent, id: string) => boolean
  /** Ends a keyboard drag that lost focus: the card stays where it was. */
  readonly blur: () => void
  /** Whether a click is the end of a drag, not a click on the card. */
  readonly consumedClick: () => boolean
  /** Lets the pointer land in a column; returns the function that removes it. */
  readonly registerColumn: (id: string, handle: ColumnHandle) => () => void
}

export const createBoardDrag = (options: BoardDragOptions): BoardDrag => {
  const [state, setState] = createSignal<DragState | null>(null)
  const columns = new Map<string, ColumnHandle>()
  let preview: HTMLElement | undefined
  /**
   * What the pointer is over while a card is carried: the grabbing cursor, and no text to select.
   * A layer of its own, not styles on `body`: those are inherited, and setting or clearing them
   * restyles every element of the page, 100–200 ms on a slow phone, as the card is dropped.
   */
  let cover: HTMLElement | undefined
  let pointer = { x: 0, y: 0 }
  let frame = 0
  /** A drag just ended: the click that follows the release does not open the card. */
  let justDropped = false

  /** The other carried cards are not places to land: the line sits among the rest. */
  const remaining = (column: string, carried: ReadonlyArray<string>) =>
    (options.lanes()[column] ?? []).filter((id) => !carried.includes(id))

  const describe = (current: DragState, over: Over) => {
    const rest = remaining(over.column, current.ids)
    const index = over.before === null ? rest.length : rest.indexOf(over.before)
    const key = options.taskName(current.ids[0] ?? "")
    const column = options.columnName(over.column)
    const position = index + 1
    // The column's real size, not the cards loaded so far; the carried ones count once.
    const lane = options.lanes()[over.column] ?? []
    const inside = current.ids.filter((id) => lane.includes(id)).length
    const total = options.columnSize(over.column) - inside + current.ids.length
    return t`${key} is over ${column}, position ${position} of ${total}.`
  }

  const overAt = (x: number, y: number, carried: ReadonlyArray<string>): Over | null => {
    for (const [column, handle] of columns) {
      const box = handle.section.getBoundingClientRect()
      if (x < box.left || x > box.right) continue
      // Several cards land at the end. One card lands before the card under the pointer (or the
      // next one below it): the line is always above the pointer, the copy hangs below it.
      if (carried.length > 1) return { column, before: null }
      const area = handle.scroller.getBoundingClientRect()
      const local = y - area.top + handle.scroller.scrollTop
      const next = handle.items().find((item) => !carried.includes(item.id) && item.end > local)
      return { column, before: next?.id ?? null }
    }
    return null
  }

  const movePreview = () => {
    if (preview !== undefined) {
      preview.style.transform = `translate3d(${pointer.x}px, ${pointer.y}px, 0) rotate(1.5deg)`
    }
  }

  /** Scrolls the board and the column under the pointer while it rests near their edges. */
  const autoscroll = () => {
    const current = state()
    if (current === null || current.mode !== "pointer") return
    const speed = (distance: number) => Math.ceil(((EDGE - distance) / EDGE) * MAX_SPEED)
    const board = options.board()
    if (board !== undefined) {
      const box = board.getBoundingClientRect()
      if (pointer.x - box.left < EDGE) board.scrollLeft -= speed(pointer.x - box.left)
      else if (box.right - pointer.x < EDGE) board.scrollLeft += speed(box.right - pointer.x)
    }
    const column = current.over === null ? undefined : columns.get(current.over.column)
    if (column !== undefined) {
      const box = column.scroller.getBoundingClientRect()
      if (pointer.y - box.top < EDGE && pointer.y > box.top - EDGE) {
        column.scroller.scrollTop -= speed(Math.max(0, pointer.y - box.top))
      } else if (box.bottom - pointer.y < EDGE && pointer.y < box.bottom + EDGE) {
        column.scroller.scrollTop += speed(Math.max(0, box.bottom - pointer.y))
      }
    }
    follow()
    frame = requestAnimationFrame(autoscroll)
  }

  /** Recomputes the landing place under the pointer, announcing a change of column. */
  const follow = () => {
    const current = state()
    if (current === null) return
    const over = overAt(pointer.x, pointer.y, current.ids)
    if (over?.column === current.over?.column && over?.before === current.over?.before) return
    if (over !== null && over.column !== current.over?.column) announce(describe(current, over))
    setState({ ...current, over })
  }

  const finish = (dropped: boolean) => {
    const current = state()
    cancelAnimationFrame(frame)
    preview?.remove()
    preview = undefined
    cover?.remove()
    cover = undefined
    setState(null)
    if (current === null) return
    const key = options.taskName(current.ids[0] ?? "")
    if (!dropped || current.over === null) {
      announce(t`Moving ${key} was cancelled.`)
      return
    }
    const column = options.columnName(current.over.column)
    const count = current.ids.length
    announce(
      count === 1
        ? t`${key} was dropped in ${column}.`
        : t`${count} tasks were dropped in ${column}.`,
    )
    options.drop(current.ids, current.over, current.mode)
  }

  /** The cards a press on `id` carries: the selection when the card is part of it. */
  const carried = (id: string) => {
    const selected = options.selected()
    return selected.has(id) && selected.size > 1
      ? [id, ...[...selected].filter((other) => other !== id)]
      : [id]
  }

  const lift = (id: string, card: HTMLElement) => {
    const ids = carried(id)
    // The copy that follows the pointer: the card itself, lifted and opaque, with the count of
    // the others. It keeps the pointer's place across the card and hangs just below it.
    const box = card.getBoundingClientRect()
    preview = card.cloneNode(true) as HTMLElement
    preview.removeAttribute("id")
    preview.setAttribute("aria-hidden", "true")
    preview.inert = true
    Object.assign(preview.style, {
      position: "fixed",
      left: `${box.left - pointer.x}px`,
      top: `${HANG}px`,
      width: `${box.width}px`,
      margin: "0",
      pointerEvents: "none",
      zIndex: "60",
    })
    preview.dataset["dragging"] = ""
    preview.querySelector("article")?.setAttribute("data-dragging", "")
    if (ids.length > 1) {
      const badge = document.createElement("span")
      badge.textContent = String(ids.length)
      badge.className =
        "absolute -top-2 -right-2 flex h-5 min-w-5 items-center justify-center rounded-full bg-accent px-1.5 text-xs font-semibold text-accent-fg"
      preview.append(badge)
    }
    cover = document.createElement("div")
    cover.className = "fixed inset-0 z-60 cursor-grabbing select-none"
    cover.setAttribute("aria-hidden", "true")
    document.body.append(cover, preview)
    movePreview()
    const current: DragState = { ids, mode: "pointer", over: null }
    setState(current)
    announce(t`Picked up ${options.taskName(id)}.`)
    follow()
    frame = requestAnimationFrame(autoscroll)
  }

  /**
   * A mouse or pen drags once it moved a few pixels; a finger drags from the grip at once,
   * elsewhere after resting a moment, so swiping scrolls.
   */
  const press = (event: PointerEvent, id: string, card: HTMLElement, fromGrip: boolean) => {
    if (event.button !== 0 || state() !== null) return
    const start = { x: event.clientX, y: event.clientY }
    const touch = event.pointerType === "touch"
    let lifted = false
    let hold: number | undefined
    pointer = { ...start }
    // Once a finger lifted the card, moving it carries the card instead of scrolling the page.
    const holdStill = (next: TouchEvent) => {
      if (lifted) next.preventDefault()
    }
    const stop = () => {
      window.clearTimeout(hold)
      window.removeEventListener("touchmove", holdStill)
      window.removeEventListener("pointermove", move)
      window.removeEventListener("pointerup", up)
      window.removeEventListener("pointercancel", cancel)
      window.removeEventListener("keydown", key, true)
    }
    const move = (next: PointerEvent) => {
      if (next.pointerId !== event.pointerId) return
      pointer = { x: next.clientX, y: next.clientY }
      if (!lifted) {
        const distance = Math.hypot(pointer.x - start.x, pointer.y - start.y)
        if (touch && !fromGrip) {
          // The finger moved before the hold: it is scrolling, not dragging.
          if (distance > START_DISTANCE * 2) stop()
          return
        }
        if (distance < START_DISTANCE) return
        lifted = true
        lift(id, card)
      }
      next.preventDefault()
      movePreview()
      follow()
    }
    const up = (next: PointerEvent) => {
      if (next.pointerId !== event.pointerId) return
      stop()
      if (!lifted) return
      justDropped = true
      setTimeout(() => (justDropped = false))
      finish(true)
    }
    const cancel = () => {
      stop()
      if (lifted) finish(false)
    }
    const key = (next: KeyboardEvent) => {
      if (next.key !== "Escape" || !lifted) return
      next.preventDefault()
      next.stopPropagation()
      cancel()
    }
    if (touch && !fromGrip) {
      hold = window.setTimeout(() => {
        lifted = true
        navigator.vibrate?.(10)
        lift(id, card)
      }, TOUCH_HOLD_MS)
    }
    if (touch) window.addEventListener("touchmove", holdStill, { passive: false })
    window.addEventListener("pointermove", move, { passive: false })
    window.addEventListener("pointerup", up)
    window.addEventListener("pointercancel", cancel)
    window.addEventListener("keydown", key, true)
  }

  /** Lifts the card from the keyboard, at its own place. */
  const liftByKeyboard = (id: string) => {
    const lanes = options.lanes()
    const column = laneOf(lanes, id)
    if (column === undefined) return
    const ids = carried(id)
    const lane = lanes[column] ?? []
    const after = lane.slice(lane.indexOf(id) + 1).find((other) => !ids.includes(other))
    const current: DragState = {
      ids,
      mode: "keyboard",
      over: { column, before: ids.length > 1 ? null : (after ?? null) },
    }
    setState(current)
    announce(
      `${describe(current, current.over as Over)} ${t`Arrow keys move it, Space drops it, Escape cancels.`}`,
    )
  }

  /** One keyboard step: another column (Left, Right) or another place in this one (Up, Down). */
  const step = (key: string) => {
    const current = state()
    if (current === null || current.over === null) return
    const lanes = options.lanes()
    const order = Object.keys(lanes).filter(
      (column) => !options.collapsed().has(column) || column === current.over?.column,
    )
    const rest = remaining(current.over.column, current.ids)
    const index = current.over.before === null ? rest.length : rest.indexOf(current.over.before)
    let over: Over | null = null
    if (key === "ArrowLeft" || key === "ArrowRight") {
      const next = order[order.indexOf(current.over.column) + (key === "ArrowRight" ? 1 : -1)]
      if (next === undefined) return
      const target = remaining(next, current.ids)
      const place = current.ids.length > 1 ? target.length : Math.min(index, target.length)
      over = { column: next, before: target[place] ?? null }
    } else if ((key === "ArrowUp" || key === "ArrowDown") && current.ids.length === 1) {
      const place = index + (key === "ArrowDown" ? 1 : -1)
      if (place < 0 || place > rest.length) return
      over = { column: current.over.column, before: rest[place] ?? null }
    }
    if (over === null) return
    const next = { ...current, over }
    setState(next)
    announce(describe(next, over))
  }

  const gripKey = (event: KeyboardEvent, id: string): boolean => {
    const current = state()
    if (current === null) {
      if (event.key !== " " && event.key !== "Enter") return false
      liftByKeyboard(id)
      return true
    }
    if (current.mode !== "keyboard") return false
    if (event.key === " " || event.key === "Enter") finish(true)
    else if (event.key === "Escape" || event.key === "Tab") finish(false)
    else if (event.key.startsWith("Arrow")) step(event.key)
    else return false
    return event.key !== "Tab"
  }

  onCleanup(() => {
    cancelAnimationFrame(frame)
    preview?.remove()
    cover?.remove()
  })

  return {
    state,
    press,
    gripKey,
    blur: () => {
      if (state()?.mode === "keyboard") finish(false)
    },
    consumedClick: () => justDropped,
    registerColumn: (id, handle) => {
      columns.set(id, handle)
      return () => {
        if (columns.get(id) === handle) columns.delete(id)
      }
    },
  }
}
