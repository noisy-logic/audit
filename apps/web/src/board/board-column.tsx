import type { BoardView } from "@audit/domain/tasks/schema"
import { createAttachedRef } from "@audit/kit/attached.ts"
import { BoardColumn, DropIndicator } from "@audit/kit/board"
import { createMedia, PHONE } from "@audit/kit/media.ts"
import type { MenuEntry } from "@audit/kit/menu"
import { cx, fieldInput, quietField } from "@audit/kit/recipes.ts"
import { Skeleton } from "@audit/kit/skeleton"
import { useStrings } from "@audit/kit/strings"
import { t } from "@lingui/core/macro"
import { createVirtualRows } from "@audit/kit/virtualizer.ts"
import { defaultRangeExtractor, type Range } from "@tanstack/solid-virtual"
import Plus from "lucide-solid/icons/plus"
import {
  batch,
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
  type JSX,
} from "solid-js"
import type { BoardDrag } from "./drag.ts"

type Column = BoardView["columns"][number]

/**
 * A card's height before it is measured: a one-line title and its facts. Too low and a jump down
 * a long column draws cards its measures then push out of view, and draws others in their place.
 */
const ESTIMATE = 78
/** The project line above the title, on boards where projects mix. */
const CONTEXT_LINE = 18
/** Space between cards, kept inside each item so the list measures it. */
const GAP = 6
/** Cards left before the end of what is loaded when the next page is asked for. */
const AHEAD = 10

export interface ColumnViewProps {
  readonly column: Column
  /** The column's card ids in order. */
  readonly ids: ReadonlyArray<string>
  /**
   * The board's tab stop: its row stays drawn while it is out of view, so focus in it is never
   * dropped by a scroll or a new order.
   */
  readonly keep: string | undefined
  readonly collapsed: boolean
  readonly onCollapsedChange: (collapsed: boolean) => void
  readonly entries?: ReadonlyArray<MenuEntry>
  readonly editable: boolean
  /** Offline the quick add keeps what is typed and adds nothing. */
  readonly online: boolean
  /** Filters are on: an empty column only means nothing matched, so it offers no quick add. */
  readonly filtered: boolean
  readonly drag: BoardDrag
  readonly card: (id: string) => JSX.Element
  /** Scrolls a card into view (it may not be drawn yet in a long column). */
  readonly exposeReveal: (reveal: (id: string) => void) => void
  readonly onQuickAdd: (title: string) => Promise<unknown>
  /** The quick add field, for the `c` key. */
  readonly quickAddRef: (element: HTMLInputElement) => void
  readonly onQuickAddEscape: () => void
  readonly onLoadMore: () => void
  readonly loadingMore: boolean
  /** Its cards name their project above the title. */
  readonly withContext: boolean
  /** Which cards the column holds, when not all of them. */
  readonly note?: string
}

/**
 * A column of the board: the kit's tray with its count and limit, collapse, the column menu, the
 * cards as a list that draws only what is in view (thousands of cards stay fast), and the quick
 * add field at the bottom. While a card is carried over it, a line shows where it will land.
 */
export const ColumnView = (props: ColumnViewProps) => {
  let scroller: HTMLDivElement | undefined
  const [attachedScroller, attachScroller] = createAttachedRef<HTMLDivElement>()
  let section: HTMLDivElement | undefined
  let quickAdd: HTMLInputElement | undefined
  // A new function for each new order, and only then: the virtualizer lays out its rows again
  // when the count or this function changes (a card moved within its column keeps the count),
  // and a change elsewhere on the board leaves this column's rows alone.
  const ids = createMemo(() => props.ids)
  const keyOf = createMemo(() => {
    const order = ids()
    return (index: number) => order[index] ?? index
  })
  const kept = createMemo(() => (props.keep === undefined ? -1 : ids().indexOf(props.keep)))
  const rangeExtractor = createMemo(() => {
    const index = kept()
    return (range: Range) => {
      const shown = defaultRangeExtractor(range)
      return index < 0 || shown.includes(index) ? shown : [...shown, index].sort((a, b) => a - b)
    }
  })
  const virtual = createVirtualRows<HTMLDivElement>({
    get count() {
      return ids().length
    },
    getScrollElement: () => attachedScroller() ?? null,
    estimateSize: () => ESTIMATE + (props.withContext ? CONTEXT_LINE : 0) + GAP,
    get getItemKey() {
      return keyOf()
    },
    get rangeExtractor() {
      return rangeExtractor()
    },
    overscan: 3,
  })
  const virtualizer = virtual.instance
  /**
   * Where the virtualizer has a card now, by the keys it was last given: the order it measures
   * with, even while a new one waits in a transition (where `ids()` read here is still the old).
   */
  const placeOf = (id: string) => {
    const { count, getItemKey } = virtualizer.options
    for (let index = 0; index < count; index += 1) if (getItemKey(index) === id) return index
    return -1
  }
  // Rows are measured by the card they draw, from the observer's own entry. The virtualizer's
  // way reads a row's index from the DOM, which still holds the last order while a new one
  // comes in: a height then went to the card that took that place. Until its first entry, a row
  // has its cached or estimated height; nothing is read from the layout on the way.
  // One batch for the whole entry list: each height the virtualizer takes says it changed, and
  // the rows are drawn again once for all of them, not once each.
  const rows = new ResizeObserver((entries) =>
    batch(() => {
      for (const entry of entries) {
        const id = (entry.target as HTMLElement).dataset["rowFor"]
        const index = id === undefined ? -1 : placeOf(id)
        const size = entry.borderBoxSize[0]?.blockSize
        if (index >= 0 && size !== undefined) virtualizer.resizeItem(index, Math.round(size))
      }
    }),
  )
  onCleanup(() => rows.disconnect())

  // A phone shows one column at a time: only the one in view and those beside it draw their
  // cards, the rest keep their height and draw nothing until a swipe brings them near.
  const phone = createMedia(PHONE)
  const [near, setNear] = createSignal(!phone())
  const drawn = () => !phone() || near()
  onMount(() => {
    const board = section?.parentElement
    if (section === undefined || board === null || board === undefined) return setNear(true)
    // Until the first answer, from its place: the board opens scrolled to its first column.
    setNear([...board.children].indexOf(section) <= 1)
    const watch = new IntersectionObserver(
      (entries) => {
        const entry = entries.at(-1)
        if (entry !== undefined) setNear(entry.isIntersecting)
      },
      { root: board, rootMargin: "0px 50%" },
    )
    watch.observe(section)
    onCleanup(() => watch.disconnect())
  })

  onMount(() => {
    if (section === undefined || scroller === undefined) return
    const stop = props.drag.registerColumn(props.column.id, {
      section,
      scroller,
      items: () =>
        virtualizer.measurementsCache.map((item) => ({
          id: String(item.key),
          start: item.start,
          end: item.end - GAP,
        })),
    })
    onCleanup(stop)
  })
  props.exposeReveal((id) => {
    const index = props.ids.indexOf(id)
    if (index < 0) return
    setNear(true)
    // A card already in view stays where it is, and nothing is read from the layout to say so.
    const item = virtualizer.measurementsCache[index]
    const top = virtualizer.scrollOffset ?? 0
    const height = virtualizer.scrollRect?.height ?? 0
    if (item !== undefined && height > 0 && item.start >= top && item.end - GAP <= top + height)
      return
    virtualizer.scrollToIndex(index, { align: "auto" })
  })

  // The next page loads before the last loaded card comes into view.
  createEffect(() => {
    const last = virtual.rows().at(-1)
    if (last === undefined || props.column.nextCursor === null || props.loadingMore) return
    if (last.index >= props.ids.length - AHEAD) props.onLoadMore()
  })

  const over = () => {
    const state = props.drag.state()
    return state?.over?.column === props.column.id ? state : undefined
  }
  /** Where the landing line sits: above the card it is before, else under the last card. */
  const lineTop = () => {
    const state = over()
    if (state === undefined || state.ids.length > 1) return undefined
    const items = virtualizer.measurementsCache.filter(
      (item) => !state.ids.includes(String(item.key)),
    )
    const before = state.over?.before
    if (before !== null && before !== undefined) {
      const item = virtualizer.measurementsCache.find((candidate) => candidate.key === before)
      return item === undefined ? undefined : Math.max(0, item.start - GAP / 2 - 1)
    }
    const last = items.at(-1)
    return last === undefined ? 0 : last.end - GAP / 2 - 1
  }

  const adding = () => props.editable && !(props.filtered && props.ids.length === 0)

  return (
    <div
      ref={(element) => (section = element)}
      data-column-id={props.column.id}
      class={cx(
        "flex max-h-full min-h-0 shrink-0 self-stretch rounded-lg",
        // An open column takes its share of the row, 256 to 288 px; a phone shows one at a time.
        !props.collapsed &&
          "max-w-72 grow basis-64 max-md:max-w-none max-md:grow-0 max-md:basis-auto",
        over() !== undefined && over()?.ids.length !== 1 && "ring-2 ring-focus",
      )}
    >
      <BoardColumn
        title={props.column.name}
        count={props.column.taskCount}
        limit={props.column.wipLimit ?? undefined}
        collapsed={props.collapsed}
        onCollapsedChange={props.onCollapsedChange}
        entries={props.entries}
        note={props.note}
        class="h-full max-h-full"
        scrollRef={(element) => {
          scroller = element
          attachScroller(element)
        }}
        // An empty column that can be written to is just its "Add a task" line; else one quiet line.
        empty={
          over() !== undefined ? (
            <DropIndicator class="mx-1 my-2" />
          ) : props.editable && !props.filtered ? null : undefined
        }
        onAdd={adding() ? () => quickAdd?.focus() : undefined}
        footer={
          adding() ? (
            <QuickAdd
              column={props.column.name}
              online={props.online}
              onAdd={props.onQuickAdd}
              ref={(element) => {
                quickAdd = element
                props.quickAddRef(element)
              }}
              onEscape={props.onQuickAddEscape}
            />
          ) : undefined
        }
      >
        <ul
          class="relative w-full shrink-0"
          style={{ height: `${virtual.total()}px` }}
          aria-label={props.column.name}
        >
          {/* Rows are keyed by card, not by the virtualizer's item objects (new on every
              measure): a card keeps its element, and the focus in it, while the list moves. */}
          <For
            each={virtual
              .rows()
              .filter((row) => drawn() || row.index === kept())
              .map((row) => String(row.key))}
          >
            {(id) => {
              const row = () => virtual.rows().find((item) => item.key === id)
              return (
                <li
                  data-row-for={id}
                  data-index={row()?.index}
                  ref={(element) => {
                    rows.observe(element)
                    onCleanup(() => rows.unobserve(element))
                  }}
                  aria-setsize={props.column.taskCount}
                  aria-posinset={(row()?.index ?? 0) + 1}
                  class="absolute inset-x-0 top-0"
                  style={{
                    transform: `translateY(${row()?.start ?? 0}px)`,
                    "padding-bottom": `${GAP}px`,
                  }}
                >
                  {props.card(id)}
                </li>
              )
            }}
          </For>
          <Show when={lineTop()}>
            {(top) => (
              <li aria-hidden="true" class="absolute inset-x-0" style={{ top: `${top()}px` }}>
                <DropIndicator />
              </li>
            )}
          </Show>
        </ul>
        {/* Only while the next page is on its way: an idle column animates nothing. */}
        <Show when={props.loadingMore}>
          <div class="flex flex-col gap-2" aria-hidden="true">
            <Skeleton class="h-16 w-full rounded-lg" />
          </div>
        </Show>
      </BoardColumn>
    </div>
  )
}

/** "Add a task" at the bottom of a column: Enter adds, the field stays for the next one. */
const QuickAdd = (props: {
  column: string
  online: boolean
  onAdd: (title: string) => Promise<unknown>
  ref: (element: HTMLInputElement) => void
  onEscape: () => void
}) => {
  const strings = useStrings()
  const [value, setValue] = createSignal("")
  const [busy, setBusy] = createSignal(false)
  return (
    <div
      class={cx(
        quietField,
        "flex h-9 items-center gap-2 px-2.5 text-fg-subtle focus-within:text-fg pointer-coarse:min-h-11",
      )}
    >
      <Plus size={16} aria-hidden="true" class="shrink-0" />
      <input
        ref={props.ref}
        value={value()}
        aria-label={strings.addTo(props.column)}
        placeholder={t`Add a task`}
        dir="auto"
        maxLength={300}
        aria-busy={busy() || undefined}
        class={cx(fieldInput, "text-base")}
        onInput={(event) => setValue(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault()
            setValue("")
            props.onEscape()
            return
          }
          if (event.key !== "Enter" || event.isComposing) return
          event.preventDefault()
          const title = value().trim()
          if (title === "" || busy() || !props.online) return
          setBusy(true)
          setValue("")
          void props.onAdd(title).then(
            () => setBusy(false),
            () => {
              setBusy(false)
              setValue(title)
            },
          )
        }}
      />
    </div>
  )
}
