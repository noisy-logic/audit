// Named parts, not the `Dialog` namespace: Kobalte builds `AlertDialog` by assigning its parts onto
// the same root function, so once alert-dialog loads, `Dialog.Content` is the alert one.
import * as Base from "@kobalte/core/dialog"
import CornerDownLeft from "lucide-solid/icons/corner-down-left"
import Search from "lucide-solid/icons/search"
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  on,
  Show,
  type JSX,
} from "solid-js"
import type { Icon } from "./button.tsx"
import { createReturnFocus } from "./return-focus.ts"
import { cx, kbd } from "./recipes.ts"
import { keepKeysPressedOutside } from "./pressed-keys.ts"
import { useStrings } from "./strings.tsx"

export type CommandItem = {
  id: string
  label: string
  icon?: Icon
  /** Muted text after the label (the area, a path). */
  hint?: string
  /** Shortcut shown at the end. */
  shortcut?: string
  /** Extra words that match this item. */
  keywords?: ReadonlyArray<string>
  onSelect: () => void
}

export type CommandGroup = { label: string; items: ReadonlyArray<CommandItem> }

export type CommandPaletteProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Names the dialog and the input. */
  label: string
  placeholder: string
  query: string
  onQueryChange: (query: string) => void
  /** Groups to show; filtered by the query unless `filter` is false (the caller searched). */
  groups: ReadonlyArray<CommandGroup>
  filter?: boolean
  /** Shown with an empty query, under the results ("Search tips": `doc:`, `task:`). */
  tips?: JSX.Element
  empty?: JSX.Element
  /**
   * Results for the query typed are still on their way: Enter then waits for them and runs the
   * highlighted one once they are in, unless the person moved the highlight themselves.
   */
  busy?: boolean
  /** The item highlighted while the person has not moved the highlight (else the first). */
  preferred?: string
  /** The search found more than it shows: said under the results, and read with their count. */
  more?: boolean
}

const matches = (item: CommandItem, query: string) => {
  const needle = query.trim().toLowerCase()
  if (needle === "") return true
  return [item.label, item.hint ?? "", ...(item.keywords ?? [])].some((text) =>
    text.toLowerCase().includes(needle),
  )
}

/**
 * The command palette: a 672 px layered dialog 10 vh from the top. The input keeps focus; ↑/↓ move
 * the highlighted option (`aria-activedescendant`), Enter runs it, Escape closes.
 */
export const CommandPalette = (props: CommandPaletteProps) => {
  const strings = useStrings()
  const id = createUniqueId()
  const returnFocus = createReturnFocus(() => props.open)
  const groups = createMemo(() =>
    props.groups
      .map((group) => ({
        label: group.label,
        items:
          props.filter === false
            ? group.items
            : group.items.filter((item) => matches(item, props.query)),
      }))
      .filter((group) => group.items.length > 0),
  )
  const flat = createMemo(() => groups().flatMap((group) => group.items))
  const more = () =>
    props.more === true && props.query.trim() !== "" && !props.busy && flat().length > 0
  /** What the results come to: a new object for every query that settles, else the same one. */
  const found = createMemo(
    () => {
      if (props.query.trim() === "" || props.busy) return undefined
      const count = flat().length
      return {
        query: props.query.trim(),
        text:
          count === 0
            ? strings.noResults
            : more()
              ? `${strings.results(count)}. ${strings.moreResults}`
              : strings.results(count),
      }
    },
    undefined,
    { equals: (a, b) => a?.query === b?.query && a?.text === b?.text },
  )
  const [active, setActive] = createSignal(0)
  const [moved, setMoved] = createSignal(false)
  const [waiting, setWaiting] = createSignal(false)
  createEffect(
    on(
      () => props.query,
      () => setMoved(false),
    ),
  )
  createEffect(() => {
    const items = flat()
    if (moved()) return
    const preferred = items.findIndex((item) => item.id === props.preferred)
    setActive(Math.max(preferred, 0))
  })
  // Enter pressed before the results were in runs the highlighted result once they are.
  createEffect(() => {
    if (!waiting() || props.busy) return
    setWaiting(false)
    run(flat()[active()])
  })
  const optionId = (item: CommandItem) => `${id}-${item.id}`
  createEffect(() => {
    const item = flat()[active()]
    if (item) document.getElementById(optionId(item))?.scrollIntoView({ block: "nearest" })
  })
  function run(item: CommandItem | undefined) {
    if (item === undefined) return
    props.onOpenChange(false)
    item.onSelect()
  }
  return (
    <Base.Root open={props.open} onOpenChange={props.onOpenChange}>
      <Base.Portal>
        {/* No motion: the palette is opened from the keyboard many times a day. */}
        <Base.Overlay class="fixed inset-0 z-50 bg-backdrop" />
        <div class="fixed inset-0 z-50 flex items-start justify-center px-4 pt-(--dialog-top)">
          <Base.Content
            ref={keepKeysPressedOutside}
            aria-label={props.label}
            onCloseAutoFocus={returnFocus}
            class="flex max-h-(--dialog-max) w-full max-w-dialog-lg flex-col overflow-hidden rounded-xl bg-elevated shadow-dialog ring-1 ring-line outline-none"
          >
            <div class="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl bg-surface ring-1 ring-fill">
              <div class="flex h-11.5 shrink-0 items-center gap-3 border-b border-hairline px-4">
                <Search size={16} aria-hidden="true" class="shrink-0 text-fg-subtle" />
                <input
                  role="combobox"
                  aria-expanded="true"
                  aria-controls={`${id}-list`}
                  aria-autocomplete="list"
                  aria-activedescendant={
                    flat()[active()] ? optionId(flat()[active()] as CommandItem) : undefined
                  }
                  aria-label={props.label}
                  placeholder={props.placeholder}
                  value={props.query}
                  onInput={(event) => props.onQueryChange(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    const count = flat().length
                    const move = (index: number) => {
                      setMoved(true)
                      setActive(index)
                    }
                    if (event.key === "ArrowDown" && count > 0) move((active() + 1) % count)
                    else if (event.key === "ArrowUp" && count > 0)
                      move((active() - 1 + count) % count)
                    else if (event.key === "Home" && event.ctrlKey) move(0)
                    else if (event.key === "End" && event.ctrlKey) move(count - 1)
                    else if (event.key === "Enter") {
                      if (props.busy && !moved()) setWaiting(true)
                      else run(flat()[active()])
                    } else return
                    event.preventDefault()
                  }}
                  class="h-full min-w-0 flex-1 bg-transparent text-base text-fg outline-none placeholder:text-fg-placeholder"
                />
                <kbd class={cx(kbd, "pointer-coarse:hidden")}>Esc</kbd>
                {/* A touch screen has no Escape key: a button closes it there. Named as it reads
                    (Kobalte would name it "Dismiss"). */}
                <Base.CloseButton
                  aria-label={strings.cancel}
                  class="-me-2 hidden min-h-11 items-center rounded-md px-2 text-base font-medium text-fg pointer-coarse:inline-flex"
                >
                  {strings.cancel}
                </Base.CloseButton>
              </div>
              <div
                id={`${id}-list`}
                role="listbox"
                aria-label={props.label}
                class="min-h-0 flex-1 overflow-y-auto p-2 scroll-quiet"
              >
                <For each={groups()}>
                  {(group, index) => {
                    // By position: a label with a space ("Go to") would name two ids.
                    const labelId = `${id}-group-${index()}`
                    return (
                      <div role="group" aria-labelledby={labelId} class="pb-1">
                        <p
                          id={labelId}
                          role="presentation"
                          class="px-2 pt-2 pb-1 text-xs font-semibold text-fg-subtle"
                        >
                          {group.label}
                        </p>
                        <For each={group.items}>
                          {(item) => {
                            const highlighted = () => flat()[active()]?.id === item.id
                            return (
                              // Options are reached from the input (aria-activedescendant), so they take neither focus nor keys.
                              // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/interactive-supports-focus
                              <div
                                id={optionId(item)}
                                role="option"
                                aria-selected={highlighted()}
                                aria-keyshortcuts={
                                  item.shortcut?.includes(" ") ? undefined : item.shortcut
                                }
                                data-highlighted={highlighted() || undefined}
                                class="flex min-h-9.5 cursor-default items-center gap-3 rounded-lg px-2 py-1.5 text-base text-fg data-highlighted:bg-tint pointer-coarse:min-h-11"
                                onPointerMove={() => setActive(flat().indexOf(item))}
                                onClick={() => run(item)}
                              >
                                <Show when={item.icon}>
                                  {(icon) => {
                                    const Glyph = icon()
                                    return (
                                      <Glyph
                                        size={16}
                                        aria-hidden="true"
                                        class="shrink-0 text-fg-subtle"
                                      />
                                    )
                                  }}
                                </Show>
                                {/* On phones the hint (key, project) goes under the title, which keeps the width. */}
                                {/* Each part takes its direction from its own text, so a
                                    right-to-left name reads right in a left-to-right row. Both
                                    give way when long; the hint first. */}
                                <span class="flex min-w-0 items-baseline gap-3 max-sm:flex-col max-sm:gap-0">
                                  <span dir="auto" class="max-w-full min-w-0 truncate">
                                    {item.label}
                                  </span>
                                  <Show when={item.hint}>
                                    <span
                                      dir="auto"
                                      class="min-w-0 shrink-2 truncate text-sm text-fg-subtle max-sm:max-w-full"
                                    >
                                      {item.hint}
                                    </span>
                                  </Show>
                                </span>
                                {/* The highlighted row shows ↵ (what Enter runs) in place of its
                                    shortcut; shortcuts are read as aria-keyshortcuts, not as part
                                    of the name, and touch screens show none. */}
                                <span class="ms-auto grid shrink-0 items-center justify-items-end text-xs text-fg-subtle *:col-start-1 *:row-start-1">
                                  <Show when={item.shortcut}>
                                    <span
                                      class={cx(
                                        "pointer-coarse:hidden",
                                        highlighted() && "invisible",
                                      )}
                                      aria-hidden="true"
                                    >
                                      {item.shortcut}
                                    </span>
                                  </Show>
                                  <CornerDownLeft
                                    size={14}
                                    aria-hidden="true"
                                    class={cx(!highlighted() && "invisible")}
                                  />
                                </span>
                              </div>
                            )
                          }}
                        </For>
                      </div>
                    )
                  }}
                </For>
              </div>
              <Show when={flat().length === 0}>
                {props.empty ?? (
                  <p class="px-2 py-6 text-center text-base text-fg-subtle">{strings.noResults}</p>
                )}
              </Show>
              <Show when={props.query === "" && props.tips}>
                <div class="px-2 pb-2">{props.tips}</div>
              </Show>
              <Show when={more()}>
                <p class="px-2 pt-1 pb-2 text-sm text-fg-subtle">{strings.moreResults}</p>
              </Show>
              {/* How many results the query found, read once they are in. A new node each time,
                  so a second query with as many results is read too, not taken as no change. */}
              <p role="status" class="sr-only">
                <Show when={found()} keyed>
                  {(count) => <span>{count.text}</span>}
                </Show>
              </p>
            </div>
            <div class="flex h-11 shrink-0 items-center gap-4 px-4 text-xs text-fg-subtle max-sm:hidden">
              <span class="inline-flex items-center gap-1">
                <kbd class={kbd}>↑</kbd>
                <kbd class={kbd}>↓</kbd>
                {strings.toNavigate}
              </span>
              <span class="inline-flex items-center gap-1">
                <kbd class={kbd}>↵</kbd>
                {strings.toSelect}
              </span>
            </div>
          </Base.Content>
        </div>
      </Base.Portal>
    </Base.Root>
  )
}
