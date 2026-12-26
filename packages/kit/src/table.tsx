import ArrowDown from "lucide-solid/icons/arrow-down"
import ArrowUp from "lucide-solid/icons/arrow-up"
import ChevronsUpDown from "lucide-solid/icons/chevrons-up-down"
import Ellipsis from "lucide-solid/icons/ellipsis"
import { createMemo, For, Index, Show, type JSX } from "solid-js"
import { Checkbox } from "./choice.tsx"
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
  /** Width class of the column (`w-32`); the first column takes the rest by default. */
  width?: string
  /** Hidden below 768 px when the table scrolls (secondary facts). */
  hideOnPhone?: boolean
}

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
  /** Below 768 px: scroll sideways with the first column pinned, or stack each row as a card. */
  phone?: "scroll" | "stack"
  /** Limits the height so the header sticks inside the table (`max-h-96`). */
  class?: string
}

/**
 * The data table: 14 px cells with 12 px padding, a semibold header on a `fill` rule, `tint` on
 * hover and selection. Sorting buttons sit in the headers (`aria-sort`), selection uses real
 * checkboxes, and every row action is in the row menu, so all of it works with Tab and Enter.
 */
export const DataTable = <Row,>(props: DataTableProps<Row>) => {
  const strings = useStrings()
  const selectable = () => props.selected !== undefined
  const stack = () => props.phone === "stack"
  const ids = createMemo(() => (props.rows ?? []).map(props.rowId))
  const allSelected = () => ids().length > 0 && ids().every((id) => props.selected?.has(id))
  const someSelected = () => !allSelected() && ids().some((id) => props.selected?.has(id))
  const toggle = (id: string, on: boolean) => {
    const next = new Set(props.selected)
    if (on) next.add(id)
    else next.delete(id)
    props.onSelectedChange?.(next)
  }
  const cellPad = () => (props.compact ? "px-3 py-2" : "p-3")
  const head = () =>
    props.compact
      ? "bg-elevated text-xs font-semibold text-fg-strong"
      : "bg-surface text-base font-semibold text-fg"
  // The first column stays in view while the table scrolls sideways on phones, with a fade edge.
  // While the table scrolls sideways on phones, the checkbox and the first column stay in view; a
  // fade on the first column's edge shows that more scrolls under it.
  const pinCheck = "max-md:sticky max-md:left-0 max-md:z-10"
  const pinFirst = () =>
    cx(
      "max-md:sticky max-md:z-10 max-md:min-w-56",
      selectable() ? "max-md:left-10" : "max-md:left-0",
      "max-md:after:pointer-events-none max-md:after:absolute max-md:after:inset-y-0 max-md:after:-right-3 max-md:after:w-3 max-md:after:bg-linear-to-r max-md:after:from-hairline max-md:after:to-transparent",
    )
  // Pinned body cells need their own fill, following the row's hover and selection.
  const pinnedFill =
    "max-md:bg-surface max-md:group-hover/row:bg-tint max-md:group-data-selected/row:bg-tint"
  const span = () => props.columns.length + (selectable() ? 1 : 0) + (props.rowMenu ? 1 : 0)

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

  return (
    <div class={cx("relative min-w-0 overflow-auto", props.class)}>
      <table
        class={cx(
          "w-full border-separate border-spacing-0 text-base text-fg",
          stack() && "max-md:block",
        )}
        aria-busy={props.rows === undefined || undefined}
      >
        <caption class="sr-only">{props.label}</caption>
        <thead class={cx(stack() && "max-md:sr-only")}>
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
              {(column, index) => (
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
                    column.width,
                    column.hideOnPhone && "max-md:hidden",
                    index() === 0 && !stack() && pinFirst(),
                    index() === 0 && "max-md:z-30",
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
        <tbody class={cx(stack() && "max-md:flex max-md:flex-col max-md:gap-2 max-md:p-2")}>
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
            {(rows) => (
              <For
                each={rows()}
                fallback={
                  <tr>
                    <td colSpan={span()} class="p-0">
                      {props.empty ?? (
                        <p class="p-6 text-center text-base text-fg-subtle">{strings.noResults}</p>
                      )}
                    </td>
                  </tr>
                }
              >
                {(row) => {
                  const id = props.rowId(row)
                  const isSelected = () => props.selected?.has(id) === true
                  return (
                    <tr
                      data-selected={isSelected() || undefined}
                      class={cx(
                        "group/row hover:bg-tint data-selected:bg-tint",
                        stack() &&
                          "max-md:relative max-md:flex max-md:flex-col max-md:rounded-lg max-md:p-1 max-md:ring-1 max-md:ring-line",
                      )}
                    >
                      <Show when={selectable()}>
                        <td
                          class={cx(
                            "w-10 border-b border-hairline ps-3 group-last/row:border-b-0",
                            stack() ? "max-md:border-0 max-md:pt-2" : cx(pinCheck, pinnedFill),
                          )}
                        >
                          <Checkbox
                            label={strings.selectRow(props.rowLabel(row))}
                            hideLabel
                            checked={isSelected()}
                            onChange={(on) => toggle(id, on)}
                          />
                        </td>
                      </Show>
                      <For each={props.columns}>
                        {(column, index) => (
                          <td
                            data-label={column.header}
                            class={cx(
                              "border-b border-hairline bg-inherit group-last/row:border-b-0",
                              cellPad(),
                              column.align === "end" && "text-end tabular-nums",
                              column.hideOnPhone && !stack() && "max-md:hidden",
                              index() === 0 && "font-medium text-fg-strong",
                              index() === 0 && !stack() && cx(pinFirst(), pinnedFill),
                              stack() &&
                                "max-md:flex max-md:items-baseline max-md:justify-between max-md:gap-4 max-md:border-0 max-md:py-1.5",
                              stack() && index() > 0 && "max-md:text-end",
                              stack() && index() === 0 && props.rowMenu && "max-md:pe-10",
                              stack() &&
                                index() > 0 &&
                                "max-md:before:shrink-0 max-md:before:text-start max-md:before:text-sm max-md:before:font-normal max-md:before:text-fg-subtle max-md:before:content-[attr(data-label)]",
                            )}
                          >
                            {column.cell(row)}
                          </td>
                        )}
                      </For>
                      <Show when={props.rowMenu}>
                        {(menu) => (
                          <td
                            class={cx(
                              "w-12 border-b border-hairline pe-3 text-end group-last/row:border-b-0",
                              stack() && "max-md:absolute max-md:right-1 max-md:border-0",
                            )}
                          >
                            <Menu
                              entries={menu()(row)}
                              placement="bottom-end"
                              trigger={(trigger) => (
                                <button
                                  {...trigger}
                                  type="button"
                                  class={iconButton("ghost", "sm")}
                                  aria-label={`${strings.moreActions}: ${props.rowLabel(row)}`}
                                >
                                  <Ellipsis size={16} aria-hidden="true" />
                                </button>
                              )}
                            />
                          </td>
                        )}
                      </Show>
                    </tr>
                  )
                }}
              </For>
            )}
          </Show>
        </tbody>
      </table>
    </div>
  )
}
