import ArrowDown from "lucide-solid/icons/arrow-down"
import ArrowUp from "lucide-solid/icons/arrow-up"
import ChevronsUpDown from "lucide-solid/icons/chevrons-up-down"
import Ellipsis from "lucide-solid/icons/ellipsis"
import {
  createMemo,
  createSignal,
  For,
  Index,
  onCleanup,
  Show,
  type Accessor,
  type JSX,
} from "solid-js"
import { Checkbox } from "./choice.tsx"
import { createMedia, PHONE } from "./media.ts"
import { Menu, type MenuEntry } from "./menu.tsx"
import { cx, iconButton } from "./recipes.ts"
import { Skeleton } from "./skeleton.tsx"
import { useStrings } from "./strings.tsx"

export type Column<Row> = {
  id: string
  header: string
  cell: (row: Row) => JSX.Element
  sortable?: boolean
  align?: "start" | "end"
  /** Width class of the column (`w-32`); the title column takes the rest by default. */
  width?: string
  /**
   * `key`: an object key (`web#128`) in its own narrow column, muted and tabular, before the
   * title. The first other column is the title: the object's name, linking to it.
   */
  kind?: "key"
  /**
   * Below 768 px. In a scrolling table: `hidden` drops the column. In a stacked table every
   * other column joins one line under the title; `labelled` shows its header before the value
   * (for values that do not explain themselves), `hidden` drops it.
   */
  phone?: "labelled" | "hidden"
  /**
   * Shown from this width up (`lg` 1024 px, `xl` 1280 px), for a column that matters less than the
   * room it takes: below it the title keeps its width instead of the table scrolling sideways.
   * On phones `phone` decides.
   */
  from?: "lg" | "xl"
}

/** A stacked table stacks below this width of its own box (px), whatever the window. */
const STACK_BELOW = 640

const fromClass = { lg: "md:max-lg:hidden", xl: "md:max-xl:hidden" } as const

export type Sort = { column: string; direction: "ascending" | "descending" }

export type DataTableProps<Row> = {
  /** The table's caption, read by screen readers. */
  label: string
  columns: ReadonlyArray<Column<Row>>
  /** `undefined` while loading: skeleton rows in the table's shape. */
  rows: ReadonlyArray<Row> | undefined
  rowId: (row: Row) => string
  /** Names a row in selection and menu labels. */
  rowLabel: (row: Row) => string
  sort?: Sort
  onSortChange?: (sort: Sort) => void
  /** Selected row ids; the checkbox column appears when given. */
  selected?: ReadonlySet<string>
  onSelectedChange?: (selected: Set<string>) => void
  /** The "…" menu at the end of each row. */
  rowMenu?: (row: Row) => ReadonlyArray<MenuEntry>
  /** 12 px header on `elevated`, 8 px cell padding. */
  compact?: boolean
  /** Shown in place of the rows when there are none. */
  empty?: JSX.Element
  /**
   * Below 768 px: `scroll` sideways with the key and title pinned, or `stack` each row into two
   * lines (key and title, then the other values), about 64 px per row.
   */
  phone?: "scroll" | "stack"
  /** Limits the height so the header sticks inside the table (`max-h-96`). */
  class?: string
}

/**
 * The data table: 14 px cells with 12 px padding on a shared baseline, a semibold header on a
 * `fill` rule, `tint` on hover and selection. Sorting buttons sit in the headers (`aria-sort`),
 * selection uses real checkboxes, and every row action is in the row menu, so all of it works
 * with Tab and Enter.
 */
export const DataTable = <Row,>(props: DataTableProps<Row>) => {
  const strings = useStrings()
  const selectable = () => props.selected !== undefined
  const stack = () => props.phone === "stack"
  // One layout at a time: a stacked table on a phone is its list, not a hidden table beside it.
  // It stacks as well where its own box is narrow (a tablet with the sidebar open), by the room
  // it has, not the window.
  const phone = createMedia(PHONE)
  const [boxWidth, setBoxWidth] = createSignal(Number.POSITIVE_INFINITY)
  const stacked = () => stack() && (phone() || boxWidth() < STACK_BELOW)
  const measure = (element: HTMLDivElement) => {
    if (typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(([entry]) => {
      if (entry !== undefined) setBoxWidth(entry.contentRect.width)
    })
    observer.observe(element)
    onCleanup(() => observer.disconnect())
  }
  const ids = createMemo(() => (props.rows ?? []).map(props.rowId))
  const byId = createMemo(() => new Map((props.rows ?? []).map((row) => [props.rowId(row), row])))
  // A row stays the same row while its data changes: its open menu and its focus outlive an answer
  // that brings it anew. One that is leaving keeps its last data until it is gone.
  const rowOf = (id: string) => createMemo<Row>((last) => byId().get(id) ?? last!)
  const allSelected = () => ids().length > 0 && ids().every((id) => props.selected?.has(id))
  const someSelected = () => !allSelected() && ids().some((id) => props.selected?.has(id))
  const toggle = (id: string, on: boolean) => {
    const next = new Set(props.selected)
    if (on) next.add(id)
    else next.delete(id)
    props.onSelectedChange?.(next)
  }
  // Columns are told apart by id: a caller writing `columns={[…]}` inline gets new objects on
  // every read, so object identity never matches.
  const keyId = createMemo(() => props.columns.find((column) => column.kind === "key")?.id)
  const titleId = createMemo(() => props.columns.find((column) => column.kind !== "key")?.id)
  const keyColumn = () => props.columns.find((column) => column.id === keyId())
  const titleColumn = () => props.columns.find((column) => column.id === titleId())
  const isTitle = (column: Column<Row>) => column.id === titleId()
  const restColumns = () =>
    props.columns.filter((column) => column.id !== keyId() && column.id !== titleId())
  const cellPad = () => (props.compact ? "px-3 py-2" : "p-3")
  const head = () =>
    props.compact
      ? "bg-elevated text-xs font-semibold text-fg-strong"
      : "bg-surface text-base font-semibold text-fg"
  const span = () => props.columns.length + (selectable() ? 1 : 0) + (props.rowMenu ? 1 : 0)

  // While the table scrolls sideways on phones, the checkbox, key and title stay in view; a fade
  // on the title's edge shows that more scrolls under it. The key column is 80 px wide.
  const pinCheck = "max-md:sticky max-md:left-0 max-md:z-10"
  const pinOf = (column: Column<Row>) => {
    if (stack()) return undefined
    if (column.kind === "key")
      return cx("max-md:sticky max-md:z-10", selectable() ? "max-md:left-10" : "max-md:left-0")
    if (!isTitle(column)) return undefined
    const left = keyColumn()
      ? selectable()
        ? "max-md:left-30"
        : "max-md:left-20"
      : selectable()
        ? "max-md:left-10"
        : "max-md:left-0"
    return cx(
      "max-md:sticky max-md:z-10 max-md:min-w-48",
      left,
      "max-md:after:pointer-events-none max-md:after:absolute max-md:after:inset-y-0 max-md:after:-right-3 max-md:after:w-3 max-md:after:bg-linear-to-r max-md:after:from-hairline max-md:after:to-transparent",
    )
  }
  // Pinned body cells need their own fill, following the row's hover and selection.
  const pinnedFill =
    "max-md:bg-surface max-md:group-hover/row:bg-tint max-md:group-data-selected/row:bg-tint"
  const keyText = "whitespace-nowrap font-mono text-sm text-fg-subtle tabular-nums"
  const keyCell = cx("w-20", keyText)
  // The title takes the width the other columns leave, and no more: a long name truncates in its
  // cell (`truncate` inside it) instead of pushing the other columns and the row menu away.
  const titleWidth = "w-full max-w-0 min-w-40"

  const sortHeader = (column: Column<Row>) => {
    const current = () => (props.sort?.column === column.id ? props.sort.direction : undefined)
    return (
      <button
        type="button"
        class={cx(
          "-mx-1.5 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-tint pointer-coarse:min-h-11",
          column.align === "end" && "flex-row-reverse",
        )}
        onClick={() =>
          props.onSortChange?.({
            column: column.id,
            direction: current() === "ascending" ? "descending" : "ascending",
          })
        }
      >
        {column.header}
        <Show
          when={current()}
          fallback={<ChevronsUpDown size={14} aria-hidden="true" class="opacity-40" />}
        >
          {(direction) =>
            direction() === "ascending" ? (
              <ArrowUp size={14} aria-hidden="true" />
            ) : (
              <ArrowDown size={14} aria-hidden="true" />
            )
          }
        </Show>
      </button>
    )
  }

  const rowMenu = (row: Accessor<Row>) => (
    <Show when={props.rowMenu}>
      {(menu) => (
        <Menu
          entries={menu()(row())}
          placement="bottom-end"
          trigger={(trigger) => (
            <button
              {...trigger}
              type="button"
              class={iconButton("ghost", "sm")}
              aria-label={`${strings.moreActions}: ${props.rowLabel(row())}`}
            >
              <Ellipsis size={16} aria-hidden="true" />
            </button>
          )}
        />
      )}
    </Show>
  )

  const selectBox = (id: string, row: Accessor<Row>) => (
    <Checkbox
      label={strings.selectRow(props.rowLabel(row()))}
      hideLabel
      checked={props.selected?.has(id) === true}
      onChange={(on) => toggle(id, on)}
    />
  )

  const emptyRow = () =>
    props.empty ?? <p class="p-6 text-center text-base text-fg-subtle">{strings.noResults}</p>

  return (
    <div ref={measure} class={cx("relative min-w-0 overflow-auto", props.class)}>
      <Show
        when={stacked()}
        fallback={
          <table
            class="w-full border-separate border-spacing-0 text-base text-fg"
            aria-busy={props.rows === undefined || undefined}
          >
            <caption class="sr-only">{props.label}</caption>
            <thead>
              <tr>
                <Show when={selectable()}>
                  <th
                    scope="col"
                    class={cx(
                      "sticky top-0 z-20 w-10 border-b border-fill ps-3",
                      head(),
                      !stack() && pinCheck,
                      "max-md:z-30",
                    )}
                  >
                    <Checkbox
                      label={strings.selectAll}
                      hideLabel
                      checked={allSelected()}
                      indeterminate={someSelected()}
                      disabled={ids().length === 0}
                      onChange={(on) => props.onSelectedChange?.(on ? new Set(ids()) : new Set())}
                    />
                  </th>
                </Show>
                <For each={props.columns}>
                  {(column) => (
                    <th
                      scope="col"
                      aria-sort={
                        column.sortable
                          ? props.sort?.column === column.id
                            ? props.sort.direction
                            : "none"
                          : undefined
                      }
                      class={cx(
                        "sticky top-0 z-20 border-b border-fill whitespace-nowrap",
                        head(),
                        cellPad(),
                        column.align === "end" ? "text-end" : "text-start",
                        column.kind === "key" ? "w-20" : column.width,
                        isTitle(column) && column.width === undefined && titleWidth,
                        column.phone === "hidden" && "max-md:hidden",
                        column.from && fromClass[column.from],
                        pinOf(column),
                        pinOf(column) && "max-md:z-30",
                      )}
                    >
                      {column.sortable ? sortHeader(column) : column.header}
                    </th>
                  )}
                </For>
                <Show when={props.rowMenu}>
                  <th scope="col" class={cx("sticky top-0 z-20 w-12 border-b border-fill", head())}>
                    <span class="sr-only">{strings.moreActions}</span>
                  </th>
                </Show>
              </tr>
            </thead>
            <tbody>
              <Show
                when={props.rows}
                fallback={
                  <Index each={Array.from({ length: 5 })}>
                    {() => (
                      <tr>
                        <td colSpan={span()} class={cx("border-b border-hairline", cellPad())}>
                          <Skeleton class="h-4 w-full max-w-prose" />
                        </td>
                      </tr>
                    )}
                  </Index>
                }
              >
                <For
                  each={ids()}
                  fallback={
                    <tr>
                      <td colSpan={span()} class="p-0">
                        {emptyRow()}
                      </td>
                    </tr>
                  }
                >
                  {(id) => {
                    const row = rowOf(id)
                    return (
                      <tr
                        data-selected={props.selected?.has(id) || undefined}
                        class="group/row hover:bg-tint data-selected:bg-tint"
                      >
                        <Show when={selectable()}>
                          <td
                            class={cx(
                              "w-10 border-b border-hairline ps-3 align-middle group-last/row:border-b-0",
                              pinCheck,
                              pinnedFill,
                            )}
                          >
                            {selectBox(id, row)}
                          </td>
                        </Show>
                        <For each={props.columns}>
                          {(column) => (
                            <td
                              class={cx(
                                "border-b border-hairline bg-inherit align-baseline group-last/row:border-b-0",
                                cellPad(),
                                column.align === "end" && "text-end tabular-nums",
                                column.kind === "key" && keyCell,
                                isTitle(column) &&
                                  cx(
                                    "font-medium text-fg-strong",
                                    column.width === undefined && titleWidth,
                                  ),
                                column.phone === "hidden" && "max-md:hidden",
                                column.from && fromClass[column.from],
                                pinOf(column) && cx(pinOf(column), pinnedFill),
                              )}
                            >
                              {column.cell(row())}
                            </td>
                          )}
                        </For>
                        <Show when={props.rowMenu}>
                          {/* Level with the row's first line, as the cells are, not centred on a taller row. */}
                          <td
                            class={cx(
                              "w-12 border-b border-hairline pe-3 text-end align-top group-last/row:border-b-0",
                              props.compact ? "pt-1.5" : "pt-2.5",
                            )}
                          >
                            {rowMenu(row)}
                          </td>
                        </Show>
                      </tr>
                    )
                  }}
                </For>
              </Show>
            </tbody>
          </table>
        }
      >
        {/* Phones: two lines per row, in place of the table. */}
        <ul
          class="divide-y divide-hairline"
          aria-label={props.label}
          aria-busy={props.rows === undefined || undefined}
        >
          <Show
            when={props.rows}
            fallback={
              <Index each={Array.from({ length: 4 })}>
                {() => (
                  <li class="flex flex-col gap-2 px-3 py-3">
                    <Skeleton class="h-4 w-3/4" />
                    <Skeleton class="h-3 w-1/2" />
                  </li>
                )}
              </Index>
            }
          >
            <For each={ids()} fallback={<li>{emptyRow()}</li>}>
              {(id) => {
                const row = rowOf(id)
                return (
                  <li
                    data-selected={props.selected?.has(id) || undefined}
                    class={cx(
                      "flex items-start gap-2 py-2.5 pe-1.5 hover:bg-tint data-selected:bg-tint",
                      selectable() ? "ps-1" : "ps-3",
                    )}
                  >
                    <Show when={selectable()}>
                      <div class="flex w-8 shrink-0 justify-center pt-0.5">
                        {selectBox(id, row)}
                      </div>
                    </Show>
                    <div class="min-w-0 flex-1">
                      {/* One line: the key, then the title, cut with an ellipsis at the edge. */}
                      <p class="flex min-w-0 items-baseline gap-2 text-base">
                        <Show when={keyColumn()}>
                          {(key) => (
                            <span class={cx(keyText, "shrink-0")}>{key().cell(row())}</span>
                          )}
                        </Show>
                        <Show when={titleColumn()}>
                          {(title) => (
                            <span class="flex min-w-0 flex-1 font-medium text-fg-strong [&>*]:max-w-full">
                              {title().cell(row())}
                            </span>
                          )}
                        </Show>
                      </p>
                      <div class="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-subtle">
                        <For each={restColumns().filter((column) => column.phone !== "hidden")}>
                          {(column) => (
                            <span class="inline-flex min-w-0 items-center gap-1.5">
                              <Show when={column.phone === "labelled"}>
                                <span>{column.header}</span>
                              </Show>
                              <span class="text-fg">{column.cell(row())}</span>
                            </span>
                          )}
                        </For>
                      </div>
                    </div>
                    <Show when={props.rowMenu}>
                      <div class="-me-1.5 shrink-0">{rowMenu(row)}</div>
                    </Show>
                  </li>
                )
              }}
            </For>
          </Show>
        </ul>
      </Show>
    </div>
  )
}
