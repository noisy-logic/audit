import { t } from "@lingui/core/macro"
import { createEffect, createSignal, For, onCleanup, onMount } from "solid-js"
import type { BoardColumn } from "./board-data.ts"

/**
 * Phones show one column at a time: a strip of the column names with their counts says how many
 * there are and which one is in view, follows the board as it scrolls, and jumps to a column.
 */
export const ColumnStrip = (props: {
  columns: ReadonlyArray<BoardColumn>
  board: () => HTMLElement | undefined
  onJump: (columnId: string) => void
}) => {
  const [current, setCurrent] = createSignal<string>()
  let strip: HTMLElement | undefined
  onMount(() => {
    const board = props.board()
    if (board === undefined) return
    let frame = 0
    // The column whose start is nearest the board's scroll position is the one in view.
    const follow = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        let best: string | undefined
        let distance = Number.POSITIVE_INFINITY
        const start =
          board.scrollLeft + Number.parseFloat(getComputedStyle(board).scrollPaddingLeft) || 0
        for (const column of board.querySelectorAll<HTMLElement>("[data-column-id]")) {
          const gap = Math.abs(column.offsetLeft - start)
          if (gap < distance) {
            distance = gap
            best = column.dataset["columnId"]
          }
        }
        setCurrent(best)
      })
    }
    follow()
    board.addEventListener("scroll", follow, { passive: true })
    onCleanup(() => {
      cancelAnimationFrame(frame)
      board.removeEventListener("scroll", follow)
    })
  })
  // The strip keeps the current name in sight.
  createEffect(() => {
    const id = current()
    if (id === undefined || strip === undefined) return
    strip
      .querySelector(`[data-strip-column="${id}"]`)
      ?.scrollIntoView({ inline: "nearest", block: "nearest" })
  })
  return (
    <nav
      ref={(element) => (strip = element)}
      aria-label={t`Columns`}
      class="flex shrink-0 gap-1 overflow-x-auto px-4 pt-3 [scrollbar-width:none] md:hidden"
    >
      <For each={props.columns}>
        {(column) => (
          <button
            type="button"
            data-strip-column={column.id}
            aria-current={current() === column.id ? "true" : undefined}
            class="flex h-8.5 shrink-0 items-center gap-1.5 rounded-full px-3 text-sm whitespace-nowrap text-fg-subtle hover:bg-tint aria-[current]:bg-tint aria-[current]:font-medium aria-[current]:text-fg-strong pointer-coarse:min-h-11"
            onClick={() => props.onJump(column.id)}
          >
            <span dir="auto">{column.name}</span>
            <span class="text-xs tabular-nums">{column.taskCount}</span>
          </button>
        )}
      </For>
    </nav>
  )
}
