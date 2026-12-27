import { IconButton } from "@audit/kit/button"
import { Menu, type MenuEntry } from "@audit/kit/menu"
import { t } from "@lingui/core/macro"
import Ellipsis from "lucide-solid/icons/ellipsis"
import { createEffect, createSignal, For, onCleanup, onMount, Show } from "solid-js"
import type { BoardColumn } from "./board-data.ts"

/**
 * Phones show one column at a time: a strip of the column names with their counts says how many
 * there are and which one is in view, follows the board as it scrolls, and jumps to a column. It
 * stands for the column's own header, which phones do not show: the menu at its end is the menu of
 * the column in view.
 */
export const ColumnStrip = (props: {
  columns: ReadonlyArray<BoardColumn>
  board: () => HTMLElement | undefined
  onJump: (columnId: string) => void
  /** The menu of a column, when the person may change it. */
  menu?: (columnId: string) => ReadonlyArray<MenuEntry>
}) => {
  const [current, setCurrent] = createSignal<string>()
  let strip: HTMLElement | undefined
  const shown = () => props.columns.find((column) => column.id === current())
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
    <div class="flex shrink-0 items-center gap-1 px-4 md:hidden">
      <nav
        ref={(element) => (strip = element)}
        aria-label={t`Columns`}
        class="flex min-w-0 flex-1 gap-1 overflow-x-auto [scrollbar-width:none]"
      >
        <For each={props.columns}>
          {(column) => (
            <button
              type="button"
              data-strip-column={column.id}
              aria-current={current() === column.id ? "true" : undefined}
              class="flex h-8.5 shrink-0 items-center gap-1.5 rounded-full px-3 text-sm whitespace-nowrap text-fg-subtle hover:bg-tint aria-[current]:bg-tint aria-[current]:font-medium aria-[current]:text-fg-strong pointer-coarse:min-h-11"
              onClick={() => props.onJump(column.id)}
              // Reached by Tab, a chip half out of the strip comes into it.
              onFocus={(event) =>
                event.currentTarget.scrollIntoView({ inline: "nearest", block: "nearest" })
              }
            >
              <span dir="auto">{column.name}</span>
              <span class="text-xs tabular-nums">{column.taskCount}</span>
            </button>
          )}
        </For>
      </nav>
      <Show when={props.menu !== undefined && shown()}>
        {(column) => (
          <Menu
            placement="bottom-end"
            entries={props.menu?.(column().id) ?? []}
            trigger={(trigger) => (
              <IconButton
                {...trigger}
                label={t`${column().name} options`}
                icon={Ellipsis}
                tooltip={false}
              />
            )}
          />
        )}
      </Show>
    </div>
  )
}
