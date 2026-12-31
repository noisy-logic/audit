import { shortTaskRef } from "@audit/domain/projects/refs"
import type { TaskCard } from "@audit/domain/tasks/schema"
import { Avatar } from "@audit/kit/avatar"
import { PriorityMark, type Priority as MarkPriority } from "@audit/kit/board"
import { createAttachedRef } from "@audit/kit/attached.ts"
import { iconCopies } from "@audit/kit/icon-copy.ts"
import { ContextMenu } from "@audit/kit/menu"
import { cx, iconButton } from "@audit/kit/recipes.ts"
import { Skeleton } from "@audit/kit/skeleton"
import { createVirtualRows } from "@audit/kit/virtualizer.ts"
import { defaultRangeExtractor, type Range } from "@tanstack/solid-virtual"
import { taskPageHref } from "@audit/web-core/entity-links"
import type { ListSort } from "@audit/web-core/tasks/mine"
import { priorityNames } from "@audit/web-core/tasks/labels"
import { t } from "@lingui/core/macro"
import ArrowDown from "lucide-solid/icons/arrow-down"
import ArrowUp from "lucide-solid/icons/arrow-up"
import Check from "lucide-solid/icons/check"
import Minus from "lucide-solid/icons/minus"
import ChevronsUpDown from "lucide-solid/icons/chevrons-up-down"
import Ellipsis from "lucide-solid/icons/ellipsis"
import {
  createEffect,
  createMemo,
  createSelector,
  createSignal,
  For,
  Index,
  onCleanup,
  Show,
  type JSX,
} from "solid-js"
import type { BoardKeyboard } from "../board/board-keyboard.ts"
import type { TaskKey } from "../board/board-panel.tsx"
import type { BoardSelection } from "../board/board-selection.ts"
import { dueLabel } from "../board/dates.ts"
import type { TaskMenu } from "../board/task-menu.tsx"
import { TaskMarks } from "../board/task-marks.tsx"
import { ROWS, type RowGroup, type TaskRows } from "./list-data.ts"

/**
 * Each row's height at the default text size: one line, and a 44 px target on touch screens. The
 * heights grow with the person's text size (`textScale`), as the text in them does.
 */
const ROW = 44
/** A row of a table narrower than 40rem (a phone): the title on two lines, and its project. */
const NARROW_ROW = 64
/** The width below which the table keeps only the title and the due date. */
const NARROW = 640
/**
 * A selected row under forced colours: the system's highlight, and its text on everything in it
 * (the ref, the project, the due date keep their own colours otherwise, unreadable on it).
 */
const forcedSelected =
  "forced-colors:forced-color-adjust-none forced-colors:bg-[Highlight] forced-colors:text-[HighlightText] forced-colors:[&_*]:text-[HighlightText]"
/** A group's heading row. */
const HEADING = 36
const menuIcon = iconCopies(Ellipsis, 14)

/** The root's text size against the default 16 px: 2 at 200 % text. */
const textScale = () => Number.parseFloat(getComputedStyle(document.documentElement).fontSize) / 16

/** What the table draws, in order: a group's heading, or a task's row. */
type Item = { readonly heading: RowGroup; readonly count: number } | { readonly task: TaskCard }

/** The columns the list sorts by, and the server's sort for each. */
type SortColumn = "ref" | "priority" | "due"
const SORTS: Record<SortColumn, ListSort["sort"]> = {
  ref: "number",
  priority: "priority",
  due: "dueAt",
}

/**
 * A project's tasks, or My tasks, as a table: title, ref, status, priority, assignees, due date
 * and labels, sorted by the server. It draws only the rows in view and loads the next page as the
 * end comes near, so thousands of rows stay fast. A row's title is a link to the task's page that
 * a plain click opens in the side panel; the keys, the selection and the bulk bar are the board's.
 * On a phone it keeps the title, on two lines, and the due date.
 */
export const TaskTable = (props: {
  label: string
  rows: TaskRows
  order: ListSort
  onOrder: (order: ListSort) => void
  /** The status a row shows: its column's name, or its column category where projects mix. */
  status: (task: TaskCard) => string
  /** Where projects mix: each row's project, and its full name. */
  projectName?: (task: TaskCard) => string | undefined
  memberName: (userId: string) => string
  labelName: (labelId: string) => string | undefined
  openKey: TaskKey | undefined
  keyOf: (task: TaskCard) => TaskKey
  onOpen: (task: TaskCard) => void
  selection: BoardSelection
  keyboard: BoardKeyboard
  editable: boolean
  /** The task's menu, as a card's: right click, Shift+F10, "…" and `L` on a row. */
  menu: TaskMenu
  /** Shown in place of the rows when there are none. */
  empty: JSX.Element
  /** The group of each row, when the list is grouped (its rows come ordered by group). */
  groupOf?: (task: TaskCard) => RowGroup
}) => {
  const [scroller, scrollerRef] = createAttachedRef<HTMLDivElement>()
  const [narrow, setNarrow] = createSignal(false)
  const [scale, setScale] = createSignal(textScale())
  const watchWidth = (table: HTMLElement) => {
    const observer = new ResizeObserver(([entry]) => {
      if (entry !== undefined) setNarrow(entry.contentRect.width < NARROW)
      setScale(textScale())
    })
    observer.observe(table)
    onCleanup(() => observer.disconnect())
  }
  const rowHeight = () => Math.round((narrow() ? NARROW_ROW : ROW) * scale())
  const rows = () => props.rows.rows()
  const items = createMemo((): ReadonlyArray<Item> => {
    const group = props.groupOf
    if (group === undefined) return rows().map((task) => ({ task }))
    const groups = rows().map(group)
    const counts = new Map<string, number>()
    for (const { key } of groups) counts.set(key, (counts.get(key) ?? 0) + 1)
    const all: Array<Item> = []
    rows().forEach((task, at) => {
      const heading = groups[at]!
      if (heading.key !== groups[at - 1]?.key)
        all.push({ heading, count: counts.get(heading.key) ?? 0 })
      all.push({ task })
    })
    return all
  })
  // The row of the tab stop stays drawn wherever the list is scrolled (the wheel, Page Down), as a
  // card does on the board: the focus on it is never dropped with its element.
  const kept = createMemo(() => {
    const id = props.selection.tabStop()
    return id === undefined
      ? -1
      : items().findIndex((item) => "task" in item && item.task.id === id)
  })
  const rangeExtractor = createMemo(() => {
    const index = kept()
    return (range: Range) => {
      const shown = defaultRangeExtractor(range)
      return index < 0 || shown.includes(index) ? shown : [...shown, index].sort((a, b) => a - b)
    }
  })
  const virtual = createVirtualRows<HTMLDivElement>({
    get count() {
      return items().length
    },
    getScrollElement: () => scroller() ?? null,
    get estimateSize() {
      const all = items()
      const row = rowHeight()
      return (index: number) =>
        all[index] !== undefined && "heading" in all[index] ? Math.round(HEADING * scale()) : row
    },
    get getItemKey() {
      const all = items()
      return (index: number) => {
        const item = all[index]
        return item === undefined
          ? index
          : "heading" in item
            ? `group:${item.heading.key}`
            : item.task.id
      }
    },
    get rangeExtractor() {
      return rangeExtractor()
    },
    overscan: 10,
  })
  // Rows of another height: every row is placed again.
  createEffect(() => {
    rowHeight()
    virtual.instance.measure()
  })
  // The next page comes in before the end is reached.
  createEffect(() => {
    const last = virtual.rows().at(-1)?.index ?? 0
    if (last >= items().length - 20) props.rows.loadMore()
  })
  // The board's keys move along the rows; a row out of view scrolls in first.
  props.selection.reveals.set(ROWS, (id) => {
    const index = items().findIndex((item) => "task" in item && item.task.id === id)
    if (index >= 0) virtual.instance.scrollToIndex(index, { align: "auto" })
  })

  const isTabStop = createSelector(() => props.selection.tabStop())
  const isSelected = createSelector(
    () => props.selection.selected(),
    (id: string, selected) => selected.has(id),
  )
  const selecting = createMemo(() => props.selection.selected().size > 0)
  /** The header's box: every loaded row selected, some, or none. */
  const allChecked = createMemo((): boolean | "mixed" => {
    const selected = props.selection.selected()
    if (selected.size === 0) return false
    return rows().every((task) => selected.has(task.id)) ? true : "mixed"
  })
  const isOpen = createSelector(() => props.openKey)
  const nameOf = (task: TaskCard) =>
    props.projectName === undefined
      ? shortTaskRef(task.number)
      : (task.ref ?? shortTaskRef(task.number))

  const sortOf = (column: SortColumn) =>
    props.order.sort === SORTS[column]
      ? props.order.dir === "asc"
        ? "ascending"
        : "descending"
      : "none"
  const sortBy = (column: SortColumn) =>
    props.onOrder({
      sort: SORTS[column],
      dir: props.order.sort === SORTS[column] && props.order.dir === "asc" ? "desc" : "asc",
    })

  const grid =
    "grid grid-cols-(--task-list-cols) items-center @min-[40rem]:grid-cols-(--task-list-cols-mid) @min-[56rem]:grid-cols-(--task-list-cols-wide)"
  const cell = "min-w-0 truncate px-2"
  // What the table has room for, not the window: the side panel and the sidebar take from it too.
  const mid = "@max-[40rem]:hidden"
  const full = "@max-[56rem]:hidden"
  const box =
    "flex size-4 items-center justify-center rounded-sm text-checked-fg ring-1 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-focus forced-colors:border pointer-coarse:z-10 pointer-coarse:size-5 touch-hit"

  const SortHeader = (header: { column: SortColumn; label: string; class?: string }) => (
    <div role="columnheader" aria-sort={sortOf(header.column)} class={cx(cell, header.class)}>
      <button
        type="button"
        class="-mx-1 inline-flex min-h-8 items-center gap-1 rounded-sm px-1 font-semibold text-fg-strong hover:bg-tint pointer-coarse:min-h-11"
        onClick={() => sortBy(header.column)}
      >
        {header.label}
        {(() => {
          const sort = sortOf(header.column)
          const Icon =
            sort === "ascending" ? ArrowUp : sort === "descending" ? ArrowDown : ChevronsUpDown
          return (
            <Icon size={14} aria-hidden="true" class={sort === "none" ? "text-fg-subtle" : ""} />
          )
        })()}
      </button>
    </div>
  )

  return (
    <ContextMenu class="flex min-h-0 flex-1 flex-col short:flex-none" {...props.menu.menu}>
      <div
        ref={watchWidth}
        role="table"
        aria-label={props.label}
        aria-rowcount={props.rows.total() + 1 + (items().length - rows().length)}
        class={cx(
          "@container flex min-h-0 flex-1 flex-col px-4 pb-4 md:px-8 lg:px-10 short:flex-none",
          !props.rows.ready() && props.rows.rows().length > 0 && "opacity-60",
        )}
      >
        <div role="rowgroup">
          <div
            role="row"
            aria-rowindex={1}
            class={cx(grid, "h-10 border-b border-line text-sm text-fg-subtle pointer-coarse:h-11")}
          >
            <div role="columnheader" class={cx("flex justify-center px-2", mid)}>
              <Show when={props.editable} fallback={<span class="sr-only">{t`Selected`}</span>}>
                {/* Every row loaded; checked again (or part of them), it clears the selection. */}
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={allChecked()}
                  aria-label={t`Select all`}
                  class={cx(
                    box,
                    allChecked() === false ? "bg-surface ring-control" : "bg-checked ring-checked",
                  )}
                  onClick={() =>
                    allChecked() === false
                      ? props.selection.select(rows().map((task) => task.id))
                      : props.selection.clear()
                  }
                >
                  <Show when={allChecked() !== false}>
                    {allChecked() === true ? (
                      <Check size={12} stroke-width={3} aria-hidden="true" />
                    ) : (
                      <Minus size={12} stroke-width={3} aria-hidden="true" />
                    )}
                  </Show>
                </button>
              </Show>
            </div>
            <div role="columnheader" class={cx(cell, "font-semibold text-fg-strong")}>
              {t({ context: "task", message: "Title" })}
            </div>
            {/* The ref gives way before the status: the status says more of a task. */}
            <SortHeader column="ref" label={t`Ref`} class={full} />
            <div role="columnheader" class={cx(cell, mid, "font-semibold text-fg-strong")}>
              {t`Status`}
            </div>
            <SortHeader column="priority" label={t`Priority`} class={mid} />
            <div role="columnheader" class={cx(cell, mid, "font-semibold text-fg-strong")}>
              {t`Assignees`}
            </div>
            <SortHeader column="due" label={t`Due`} />
            <div role="columnheader" class={cx(cell, full, "font-semibold text-fg-strong")}>
              {t`Labels and tags`}
            </div>
          </div>
        </div>
        <Show
          when={props.rows.ready() || rows().length > 0}
          fallback={
            <div aria-busy="true" class="flex flex-col gap-2 py-2">
              <p class="sr-only">{t`Loading tasks…`}</p>
              <Index each={[0, 1, 2, 3, 4, 5]}>{() => <Skeleton class="h-8" />}</Index>
            </div>
          }
        >
          <Show when={rows().length > 0} fallback={props.empty}>
            <div
              ref={scrollerRef}
              role="rowgroup"
              // The one lane of rows, where the board's keys and panel look for a row.
              data-column-id={ROWS}
              class="min-h-0 flex-1 overflow-y-auto short:max-h-(--board-short)"
            >
              <div class="relative w-full" style={{ height: `${virtual.total()}px` }}>
                <For each={virtual.rows().map((row) => row.index)}>
                  {(index) => {
                    const item = () => items()[index]
                    const task = () => {
                      const shown = item()
                      return shown !== undefined && "task" in shown ? shown.task : undefined
                    }
                    const top = () =>
                      `translateY(${virtual.rows().find((row) => row.index === index)?.start ?? 0}px)`
                    return (
                      <Show
                        when={task()}
                        fallback={
                          <Show
                            when={(() => {
                              const shown = item()
                              return shown !== undefined && "heading" in shown ? shown : undefined
                            })()}
                          >
                            {(group) => (
                              <div
                                role="row"
                                aria-rowindex={index + 2}
                                class="absolute inset-x-0 top-0 flex h-9 items-end border-b border-line px-2 pb-1.5"
                                style={{ transform: top() }}
                              >
                                <div
                                  role="columnheader"
                                  aria-colspan={8}
                                  class="flex min-w-0 items-baseline gap-2 text-sm font-medium text-fg-subtle"
                                >
                                  <span class="truncate" dir="auto">
                                    {group().heading.label}
                                  </span>
                                  <span class="tabular-nums">{group().count}</span>
                                </div>
                              </div>
                            )}
                          </Show>
                        }
                      >
                        {(shown) => {
                          const id = () => shown().id
                          const due = () => dueLabel(shown())
                          const activate = (shift: boolean) => {
                            if (props.editable && shift) props.selection.selectRun(id())
                            else props.onOpen(shown())
                          }
                          const tags = () => [
                            ...shown().labels.flatMap((label) => props.labelName(label) ?? []),
                            ...shown().tags.map((tag) => `#${tag}`),
                          ]
                          return (
                            <div
                              role="row"
                              aria-rowindex={index + 2}
                              aria-selected={props.editable ? isSelected(id()) : undefined}
                              data-task-id={id()}
                              class={cx(
                                grid,
                                "group/row absolute inset-x-0 top-0 border-b border-hairline text-sm hover:bg-tint",
                                (isSelected(id()) || isOpen(props.keyOf(shown()))) && "bg-tint",
                                isSelected(id()) && forcedSelected,
                              )}
                              style={{ transform: top(), height: `${rowHeight()}px` }}
                              onContextMenu={() => props.menu.prefetch(id())}
                            >
                              <div role="cell" class={cx("flex justify-center", mid)}>
                                <Show when={props.editable}>
                                  <button
                                    type="button"
                                    role="checkbox"
                                    tabIndex={isTabStop(id()) ? 0 : -1}
                                    aria-checked={isSelected(id())}
                                    aria-label={t`Select ${nameOf(shown())}`}
                                    class={cx(
                                      box,
                                      isSelected(id())
                                        ? "bg-checked ring-checked"
                                        : "bg-surface ring-control",
                                      !selecting() &&
                                        !isSelected(id()) &&
                                        // A touch screen has no hover to bring the box up: it shows there always.
                                        "opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100",
                                    )}
                                    // Shift+click selects the rows from the last one picked.
                                    onClick={(event) =>
                                      event.shiftKey
                                        ? props.selection.selectRun(id())
                                        : props.selection.toggle(id(), !isSelected(id()))
                                    }
                                  >
                                    <Show when={isSelected(id())}>
                                      <Check size={12} stroke-width={3} aria-hidden="true" />
                                    </Show>
                                  </button>
                                </Show>
                              </div>
                              {/* No clipping here: the title link fills the row on touch screens, the "…" is 44 px. */}
                              <div role="cell" class="flex min-w-0 flex-col px-2">
                                <div class="flex min-w-0 items-center gap-2">
                                  {/* A link: Ctrl+click and a middle click open the task in a tab. */}
                                  <a
                                    href={taskPageHref(shown())}
                                    id={`board-card-${id()}`}
                                    tabIndex={isTabStop(id()) ? 0 : -1}
                                    aria-current={isOpen(props.keyOf(shown())) ? "true" : undefined}
                                    dir="auto"
                                    class="min-w-0 truncate rounded-sm text-start font-medium text-fg-strong hover:underline focus-visible:outline-2 focus-visible:outline-focus pointer-coarse:before:absolute pointer-coarse:before:inset-0 @max-[40rem]:line-clamp-2 @max-[40rem]:whitespace-normal @max-[40rem]:wrap-break-word"
                                    onFocus={() => props.selection.setActive(id())}
                                    onKeyDown={(event) => {
                                      // Space opens the task as Enter does, as on the board, where
                                      // the title is a button; a link would scroll the page.
                                      if (
                                        event.key === " " &&
                                        !event.ctrlKey &&
                                        !event.metaKey &&
                                        !event.altKey
                                      ) {
                                        event.preventDefault()
                                        activate(event.shiftKey)
                                      } else props.menu.titleKey(event, id())
                                    }}
                                    onClick={(event) => {
                                      if (event.ctrlKey || event.metaKey || event.altKey) return
                                      event.preventDefault()
                                      activate(event.shiftKey)
                                    }}
                                  >
                                    {shown().title}
                                  </a>
                                  <TaskMarks taskId={id()} class="shrink-0" />
                                  <button
                                    type="button"
                                    tabIndex={isTabStop(id()) ? 0 : -1}
                                    aria-label={t`Actions for ${nameOf(shown())}`}
                                    aria-haspopup="menu"
                                    aria-expanded={props.menu.hasMenu(id())}
                                    class={cx(
                                      iconButton("ghost", "xs"),
                                      // Its own 20 px in the row, a 44 px target on touch screens, above the title's.
                                      "ms-auto shrink-0 pointer-coarse:z-10 pointer-coarse:min-h-0! pointer-coarse:min-w-0! touch-hit",
                                      // As the select box: up on hover and focus, always on touch screens.
                                      !props.menu.hasMenu(id()) &&
                                        "opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100",
                                    )}
                                    onClick={(event) => {
                                      props.menu.prefetch(id())
                                      // A click from Enter or Space has no pointer behind it.
                                      props.menu.openAt(event.currentTarget, event.detail === 0)
                                    }}
                                  >
                                    {menuIcon()}
                                  </button>
                                </div>
                                <Show when={props.projectName?.(shown())}>
                                  {(project) => (
                                    <span class="truncate text-xs text-fg-subtle">{project()}</span>
                                  )}
                                </Show>
                              </div>
                              <div
                                role="cell"
                                class={cx(cell, full, "font-mono text-fg-subtle tabular-nums")}
                              >
                                {/* Short: where projects are mixed, the project is under the title. */}
                                {shortTaskRef(shown().number)}
                              </div>
                              <div role="cell" class={cx(cell, mid)}>
                                {props.status(shown())}
                              </div>
                              <div role="cell" class={cx(cell, mid, "flex items-center gap-1.5")}>
                                <Show
                                  when={shown().priority === "none" ? undefined : shown().priority}
                                >
                                  {(priority) => (
                                    <>
                                      <PriorityMark
                                        priority={priority() as MarkPriority}
                                        decorative
                                      />
                                      {priorityNames()[priority()]}
                                    </>
                                  )}
                                </Show>
                              </div>
                              <div
                                role="cell"
                                class={cx(cell, mid, "flex items-center -space-x-1")}
                              >
                                <For each={shown().assignees.slice(0, 3)}>
                                  {(user) => <Avatar size="xs" name={props.memberName(user)} />}
                                </For>
                                <span class="sr-only">
                                  {shown().assignees.map(props.memberName).join(", ")}
                                </span>
                              </div>
                              <div
                                role="cell"
                                class={cx(
                                  cell,
                                  "tabular-nums",
                                  due()?.overdue && "font-medium text-danger",
                                )}
                              >
                                {due()?.text ?? ""}
                              </div>
                              <div role="cell" class={cx(cell, full, "text-fg-subtle")}>
                                {tags().join(" ")}
                              </div>
                            </div>
                          )
                        }}
                      </Show>
                    )
                  }}
                </For>
              </div>
              <Show when={props.rows.loadingMore()}>
                <p role="status" class="py-3 text-center text-sm text-fg-subtle">
                  {t`Loading more tasks…`}
                </p>
              </Show>
            </div>
          </Show>
        </Show>
      </div>
    </ContextMenu>
  )
}
