import Plus from "lucide-solid/icons/plus"
import X from "lucide-solid/icons/x"
import { For, Show, type JSX } from "solid-js"
import { SegmentedControl, type SegmentOption } from "./choice.tsx"
import { SearchField } from "./field.tsx"
import { Menu, type MenuEntry } from "./menu.tsx"
import { badge, cx, dashedPill } from "./recipes.ts"
import { useStrings } from "./strings.tsx"

export type FilterDefinition = {
  id: string
  label: string
  options: ReadonlyArray<{ value: string; label: string }>
  /** One value at a time (a radio list), for filters the data can only apply one of. */
  single?: boolean
}

/** Chosen values per filter id; a filter with no values is not applied. */
export type ActiveFilters = Readonly<Record<string, ReadonlyArray<string>>>

export type FilterBarProps = {
  search: string
  onSearchChange: (value: string) => void
  searchLabel: string
  /** What the field searches, shown while it is empty; the label by default. */
  searchPlaceholder?: string
  filters: ReadonlyArray<FilterDefinition>
  active: ActiveFilters
  onActiveChange: (active: ActiveFilters) => void
  /** The "+ Filter" menu opens: a filter whose options load late can ask for them. */
  onMenuOpen?: () => void
  /** Saved views as segmented tabs at the start. */
  views?: {
    label: string
    options: ReadonlyArray<SegmentOption>
    value: string
    onChange: (value: string) => void
  }
  /** The search: 26 px inside cards, 36 px at page level beside 36 px buttons; pills stay 26 px. */
  size?: "sm" | "base"
  /** Right after the filters (a count, saved views). */
  after?: JSX.Element
  /** Content at the end (a view switch, "New"). */
  end?: JSX.Element
  /**
   * `fixed`: a search of at most 280 px beside the filters (a board) that gives up width, down to
   * 160 px, before the toolbar wraps; `grow` (a table): one that takes the room left.
   */
  searchWidth?: "grow" | "fixed"
  class?: string
}

const toggled = (values: ReadonlyArray<string>, value: string, on: boolean) =>
  on ? [...values, value] : values.filter((existing) => existing !== value)

/**
 * The toolbar above a table: a search that grows, active filters as removable pills, a dashed
 * "+ Filter" pill whose menu adds them, and saved views.
 */
export const FilterBar = (props: FilterBarProps) => {
  const strings = useStrings()
  const set = (id: string, values: ReadonlyArray<string>) =>
    props.onActiveChange({ ...props.active, [id]: values })
  const valueEntries = (filter: FilterDefinition): Array<MenuEntry> =>
    filter.single
      ? [
          {
            type: "radio",
            value: props.active[filter.id]?.[0] ?? "",
            options: filter.options,
            onChange: (value: string) => set(filter.id, [value]),
            closeOnSelect: true,
          },
        ]
      : filter.options.map((option) => ({
          type: "checkbox",
          label: option.label,
          checked: (props.active[filter.id] ?? []).includes(option.value),
          onChange: (on: boolean) =>
            set(filter.id, toggled(props.active[filter.id] ?? [], option.value, on)),
        }))
  const applied = () => props.filters.filter((filter) => (props.active[filter.id] ?? []).length > 0)
  // Pills keep their own height in a 36 px toolbar too, centred on its row; on touch screens
  // each button in them is a 44 px target (on the buttons: one on the pill would cover them).
  const pillHeight = "h-6.5 pointer-coarse:h-7"
  return (
    <div
      class={cx(
        "flex flex-wrap items-center gap-2 pointer-coarse:gap-x-3 pointer-coarse:gap-y-4",
        props.class,
      )}
      role="search"
    >
      <Show when={props.views}>
        {(views) => (
          <SegmentedControl
            label={views().label}
            options={views().options}
            value={views().value}
            onChange={views().onChange}
          />
        )}
      </Show>
      <SearchField
        size={props.size ?? "sm"}
        value={props.search}
        onValueChange={props.onSearchChange}
        aria-label={props.searchLabel}
        placeholder={props.searchPlaceholder ?? props.searchLabel}
        class={
          props.searchWidth === "fixed"
            ? "max-w-70 min-w-40 flex-1 basis-40"
            : "min-w-40 flex-1 basis-48"
        }
      />
      <Menu
        onOpenChange={(open) => {
          if (open) props.onMenuOpen?.()
        }}
        entries={props.filters.map((filter) => ({
          type: "submenu",
          label: filter.label,
          entries: valueEntries(filter),
        }))}
        trigger={(trigger) => (
          <button
            {...trigger}
            type="button"
            class={cx(
              dashedPill,
              pillHeight,
              "px-2.5 text-sm hover:bg-tint hover:text-fg touch-hit",
            )}
          >
            <Plus size={12} aria-hidden="true" />
            {strings.addFilter}
          </button>
        )}
      />
      <For each={applied()}>
        {(filter) => {
          const labels = () =>
            filter.options
              .filter((option) => (props.active[filter.id] ?? []).includes(option.value))
              .map((option) => option.label)
              .join(", ")
          return (
            <span class={cx(badge("neutral"), pillHeight, "gap-0 p-0 text-sm")}>
              <Menu
                entries={valueEntries(filter)}
                trigger={(trigger) => (
                  <button
                    {...trigger}
                    type="button"
                    class="flex h-full min-w-0 items-center gap-1 rounded-s-full ps-2.5 pe-1 hover:bg-fill touch-hit"
                  >
                    <span class="text-fg-subtle">{filter.label}:</span>
                    <span class="max-w-40 truncate">{labels()}</span>
                  </button>
                )}
              />
              <button
                type="button"
                class="flex h-full items-center justify-center rounded-e-full ps-1 pe-2 text-fg-subtle hover:bg-fill hover:text-fg touch-hit"
                aria-label={strings.remove(`${filter.label}: ${labels()}`)}
                onClick={() => set(filter.id, [])}
              >
                <X size={12} aria-hidden="true" />
              </button>
            </span>
          )
        }}
      </For>
      <Show when={applied().length > 1}>
        <button
          type="button"
          class="rounded-sm px-1 text-sm text-fg-subtle hover:text-fg hover:underline touch-hit"
          onClick={() => props.onActiveChange({})}
        >
          {strings.clearFilters}
        </button>
      </Show>
      {props.after}
      <Show when={props.end}>
        <div class="ms-auto flex items-center gap-2">{props.end}</div>
      </Show>
    </div>
  )
}
