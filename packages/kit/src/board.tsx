import CalendarDays from "lucide-solid/icons/calendar-days"
import CircleAlert from "lucide-solid/icons/circle-exclamation-point"
import ChevronsLeftRight from "lucide-solid/icons/chevrons-left-right"
import Ellipsis from "lucide-solid/icons/ellipsis"
import ListChecks from "lucide-solid/icons/list-checks"
import MessageSquare from "lucide-solid/icons/message-square"
import Plus from "lucide-solid/icons/plus"
import { createContext, createSignal, For, Show, useContext, type JSX } from "solid-js"
import { AvatarGroup } from "./avatar.tsx"
import { Badge } from "./badge.tsx"
import { IconButton } from "./button.tsx"
import { iconCopies } from "./icon-copy.ts"
import { Menu, type MenuEntry } from "./menu.tsx"
import { card, cx, iconButton, type Tone } from "./recipes.ts"
import { useStrings } from "./strings.tsx"

// Every card draws these: copied, not built anew for each card.
const calendarIcon = iconCopies(CalendarDays, 12)
const overdueIcon = iconCopies(CircleAlert, 12)
const subtasksIcon = iconCopies(ListChecks, 12)
const commentsIcon = iconCopies(MessageSquare, 12)

export type BoardColumnProps = {
  title: string
  count: number
  /** Work-in-progress limit: the count turns red past it. */
  limit?: number
  /** The column menu (rename, set a limit, collapse). */
  entries?: ReadonlyArray<MenuEntry>
  /** The column menu opened or closed: entries asked for on demand may be asked for then. */
  onMenuOpenChange?: (open: boolean) => void
  /** "+" in the header: add a card to this column. */
  onAdd?: () => void
  /** A collapsed column is a 40 px strip with its name and count; it expands on click. */
  collapsed?: boolean
  onCollapsedChange?: (collapsed: boolean) => void
  /** Shown when the column has no cards. */
  empty?: JSX.Element
  /** A line under the header saying which cards the column holds, when not all of them. */
  note?: string
  /** Under the cards, outside their scroll area (a quick add field). */
  footer?: JSX.Element
  /** The cards' scroll area, for a virtual list or autoscroll while dragging. */
  scrollRef?: (element: HTMLDivElement) => void
  children?: JSX.Element
  class?: string
}

/** Whether the board's columns are named by a strip of their own on phones (`Board`'s `strip`). */
const StripContext = createContext(false)

/**
 * A board column: an `elevated` tray without an edge, 256 to 288 px wide (it takes what the row
 * leaves), a 40 px header (13 px medium muted name, count, limit, add and menu) and its cards
 * below, 6 px apart. In a board with a `strip`, the header is read, not shown on phones: the strip
 * names the column in view and carries its menu. The footer shows in an empty column, under the
 * pointer and with focus in the column (always on touch); elsewhere it is hidden but still
 * reachable, so the `c` key finds it.
 */
export const BoardColumn = (props: BoardColumnProps) => {
  const strings = useStrings()
  const strip = useContext(StripContext)
  const over = () => props.limit !== undefined && props.count > props.limit
  const count = () => (
    <span class={cx("tabular-nums", over() ? "font-semibold text-danger" : "text-fg-subtle")}>
      {props.limit === undefined ? props.count : `${props.count} / ${props.limit}`}
      <Show when={over()}>
        <span class="sr-only">, {strings.overLimit}</span>
      </Show>
    </span>
  )
  return (
    <Show
      when={!props.collapsed}
      fallback={
        <section
          aria-label={props.title}
          class={cx(
            "relative flex w-10 shrink-0 flex-col items-center rounded-lg bg-elevated py-1.5 forced-colors:outline-1 forced-colors:outline-solid",
            props.class,
          )}
        >
          <button
            type="button"
            class={iconButton("ghost", "sm")}
            aria-label={strings.expandColumn(props.title)}
            aria-expanded="false"
            onClick={() => props.onCollapsedChange?.(false)}
          >
            <ChevronsLeftRight size={14} aria-hidden="true" />
          </button>
          <p class="mt-2 flex items-center gap-2 text-sm font-medium text-fg-subtle [writing-mode:vertical-rl]">
            <span dir="auto">{props.title}</span>
            {count()}
            <Show when={props.note}>
              <span class="text-xs font-normal">{props.note}</span>
            </Show>
          </p>
        </section>
      }
    >
      <section
        aria-label={props.title}
        class={cx(
          "group/column relative flex w-64 max-w-72 shrink-0 grow snap-start flex-col rounded-lg bg-elevated forced-colors:outline-1 forced-colors:outline-solid max-md:w-column-phone max-md:max-w-none max-md:grow-0",
          props.class,
        )}
      >
        {/* A double click on the header folds the column (the menu has it too). */}
        {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
        <header
          class={cx("flex h-10 shrink-0 items-center gap-2 ps-3 pe-1.5", strip && "max-md:h-2")}
          onDblClick={(event) => {
            if (!(event.target instanceof Element) || event.target.closest("button") === null)
              props.onCollapsedChange?.(true)
          }}
        >
          <h2
            dir="auto"
            class={cx(
              "min-w-0 truncate text-sm font-medium text-fg-subtle",
              strip && "max-md:sr-only",
            )}
          >
            {props.title}
          </h2>
          <span
            class={cx(
              // A plain number beside the name, the same in both themes; past the limit, a red pill.
              // It stays whole on one line ("5 / 3"): the name gives way instead.
              "shrink-0 rounded-full text-xs leading-5 whitespace-nowrap",
              strip && "max-md:hidden",
              over() && "bg-danger-tint px-1.5",
            )}
          >
            {count()}
          </span>
          {/* Add and the menu show under the pointer and with focus, always on touch screens. */}
          <div
            class={cx(
              "ms-auto flex items-center opacity-0 group-hover/column:opacity-100 group-has-focus-visible/column:opacity-100 has-[[aria-expanded=true]]:opacity-100 pointer-coarse:opacity-100",
              strip && "max-md:hidden",
            )}
          >
            <Show when={props.onAdd}>
              <IconButton
                label={strings.addTo(props.title)}
                icon={Plus}
                size="sm"
                tooltip={false}
                onClick={() => props.onAdd?.()}
              />
            </Show>
            <Show when={props.entries}>
              {(entries) => (
                <Menu
                  placement="bottom-end"
                  entries={entries()}
                  onOpenChange={props.onMenuOpenChange}
                  trigger={(trigger) => (
                    <IconButton
                      {...trigger}
                      label={strings.columnOptions(props.title)}
                      icon={Ellipsis}
                      size="sm"
                      tooltip={false}
                    />
                  )}
                />
              )}
            </Show>
          </div>
        </header>
        <Show when={props.note}>
          <p class="-mt-1 shrink-0 px-3 pb-1.5 text-xs text-fg-subtle">{props.note}</p>
        </Show>
        {/* Not a tab stop of its own (Chrome makes a scroller one when nothing in it is): the arrow
            keys move between the cards, and the column scrolls with them. */}
        <div
          ref={(element) => props.scrollRef?.(element)}
          tabIndex={-1}
          class="flex min-h-0 flex-initial flex-col gap-1.5 overflow-x-hidden overflow-y-auto px-2 pt-1 pb-2 outline-none"
        >
          <Show
            when={props.count > 0}
            fallback={
              props.empty === undefined ? (
                <p class="px-1.5 py-1.5 text-sm text-fg-subtle">{strings.noTasks}</p>
              ) : (
                props.empty
              )
            }
          >
            {props.children}
          </Show>
        </div>
        <Show when={props.footer}>
          <div
            class={cx(
              "shrink-0 px-2 pb-2",
              props.count > 0 && "pointer-fine:column-idle:sr-only",
              // A short window (400 % zoom) has room for about one card: the line would cover the
              // card that has the focus, so it shows only once it has the focus itself.
              props.count > 0 && "short:pointer-fine:not-focus-within:sr-only",
            )}
          >
            {props.footer}
          </div>
        </Show>
        {/* The rest of the column's height: an empty column is a place to drop as tall as the others. */}
        <div class="min-h-0 flex-1" />
      </section>
    </Show>
  )
}

export type Priority = "urgent" | "high" | "medium" | "low"

const priorityBars: Record<Priority, number> = { urgent: 4, high: 3, medium: 2, low: 1 }

/**
 * Priority as signal bars, named for screen readers; urgent is red. The bars are drawn in
 * `currentColor`, so they stay in forced colours. `decorative`: beside its name (a list option).
 */
export const PriorityMark = (props: { priority: Priority; decorative?: boolean }) => {
  const strings = useStrings()
  return (
    <svg
      role={props.decorative ? undefined : "img"}
      aria-label={props.decorative ? undefined : strings.priority(props.priority)}
      aria-hidden={props.decorative ? "true" : undefined}
      viewBox="0 0 11 12"
      width="11"
      height="12"
      class={cx("shrink-0", props.priority === "urgent" ? "text-danger" : "text-fg-subtle")}
    >
      <For each={[1, 2, 3, 4]}>
        {(bar) => (
          <rect
            x={(bar - 1) * 3}
            y={12 - bar * 3}
            width="2"
            height={bar * 3}
            rx="1"
            fill="currentColor"
            opacity={bar > priorityBars[props.priority] ? 0.3 : 1}
          />
        )}
      </For>
    </svg>
  )
}

export type BoardCardProps = {
  /** The task's ref as named where the card is: `#128` on its own project's board. */
  taskRef: string
  title: string
  /** Where the title links to. */
  href?: string
  /**
   * Makes the title a button that opens the card in place (a side panel) instead of a link; the
   * attributes carry its handlers, focus order and data hooks.
   */
  titleButton?: JSX.ButtonHTMLAttributes<HTMLButtonElement> & Record<`data-${string}`, string>
  /** The card's "…" menu, just before the people; shown under the pointer and with focus. */
  menu?: JSX.Element
  /** A select box at the start of the facts line, shown while `selecting`. */
  select?: JSX.Element
  /** Some card of the board is selected: every select box shows. */
  selecting?: boolean
  /** A control only keyboards and screen readers reach (a drag grip); it shows while focused. */
  grip?: JSX.Element
  tags?: ReadonlyArray<{ label: string; tone?: Tone }>
  due?: { text: string; overdue?: boolean }
  priority?: Priority
  people?: ReadonlyArray<{ name: string; src?: string }>
  comments?: number
  /** Done and all subtasks of the task. */
  subtasks?: { done: number; total: number }
  /** The task this one is a subtask of, named (`Subtask of OPS-40`). */
  parent?: string
  /** Other features' signs (a linked pull request's state), after the counts. */
  marks?: JSX.Element
  /** Chosen (opened in the side panel, or part of a selection): a tint and an accent edge. */
  selected?: boolean
  /** Lifted while it is being dragged. */
  dragging?: boolean
  class?: string
}

/**
 * A task card: white, `line` ring, the smallest shadow, 10 px padding, the 14 px title first (at
 * most three lines; long words break). The title is the card's link and covers the whole card;
 * key, priority and facts share one 20 px line below, the people flush at its end. The title is
 * not a heading: a board's headings are its columns, not its hundreds of cards.
 */
export const BoardCard = (props: BoardCardProps) => {
  const strings = useStrings()
  return (
    <article
      // The keyboard's focus in the card shows its "…". Marked as the focus comes, not matched with
      // `:has(:focus-visible)`: the browser checks that again with every card scrolled in.
      onFocusIn={(event) =>
        event.currentTarget.toggleAttribute(
          "data-key-focus",
          event.target.matches(":focus-visible"),
        )
      }
      onFocusOut={(event) => event.currentTarget.removeAttribute("data-key-focus")}
      data-selected={props.selected || undefined}
      data-dragging={props.dragging || undefined}
      class={cx(
        card,
        "group/card relative flex flex-col gap-1.5 p-2.5 hover:bg-tint",
        // Selection is a tint and a 1 px accent edge; focus is the title's 2 px ring outside it.
        "data-selected:bg-tint data-selected:ring-accent",
        "forced-colors:outline-1 forced-colors:outline-solid forced-colors:data-selected:outline-2",
        "data-dragging:rotate-1 data-dragging:shadow-lg",
        props.class,
      )}
    >
      <Show when={props.parent}>
        <p dir="auto" class="-mb-1 min-w-0 truncate text-xs text-fg-subtle">
          {props.parent}
        </p>
      </Show>
      <div class="min-w-0 text-base font-medium text-fg-strong">
        {/* The title covers the card, so the whole card opens the task; other controls sit above it. */}
        <Show
          when={props.titleButton}
          fallback={
            <a href={props.href} dir="auto" class={cardTitle}>
              <span class="line-clamp-3">{props.title}</span>
            </a>
          }
        >
          {(attributes) => (
            <button type="button" dir="auto" {...attributes()} class={cx(cardTitle, "text-start")}>
              <span class="line-clamp-3">{props.title}</span>
            </button>
          )}
        </Show>
      </div>
      <Show when={props.grip}>
        <div
          class={cx(
            "absolute end-1.5 top-1.5 z-10 has-focus-visible:rounded-md has-focus-visible:bg-surface has-focus-visible:shadow-lg has-focus-visible:ring-1 has-focus-visible:ring-line",
            cardControl,
          )}
        >
          {props.grip}
        </div>
      </Show>
      <Show when={props.tags?.length}>
        <div class="flex flex-wrap gap-1">
          <For each={props.tags}>
            {(tag) => (
              // A long tag stops at the card's edge; its whole name is in the title.
              <Badge tone={tag.tone} title={tag.label}>
                <span dir="auto" class="min-w-0 truncate">
                  {tag.label}
                </span>
              </Badge>
            )}
          </For>
        </div>
      </Show>
      <div class="flex min-h-5 flex-wrap items-center gap-x-3 gap-y-1 text-xs whitespace-nowrap text-fg-subtle">
        {/* While a selection is being made every card shows its box here, before the ref: the
            title keeps its width. In the tab order it comes after the title, the card's first stop. */}
        <Show when={props.selecting && props.select}>
          <span class="relative z-10 -me-1 flex h-5 items-center">{props.select}</span>
        </Show>
        {/* A long project name in the ref stops at the card's edge. */}
        <span dir="auto" class="max-w-full min-w-0 truncate font-mono tabular-nums">
          {props.taskRef}
        </span>
        <Show when={props.priority}>{(priority) => <PriorityMark priority={priority()} />}</Show>
        <Show when={props.due}>
          {(due) => (
            <span
              class={cx(
                "inline-flex items-center gap-1 tabular-nums",
                due().overdue && "font-medium text-danger",
              )}
            >
              {/* Overdue is an alert sign as well as red, for those who do not see the red. */}
              <Show when={due().overdue} fallback={calendarIcon()}>
                {overdueIcon()}
              </Show>
              {due().text}
              <Show when={due().overdue}>
                <span class="sr-only">, {strings.overdue}</span>
              </Show>
            </span>
          )}
        </Show>
        <Show when={props.subtasks}>
          {(subtasks) => (
            <span class="inline-flex items-center gap-1 tabular-nums">
              {subtasksIcon()}
              <span aria-hidden="true">
                {subtasks().done}/{subtasks().total}
              </span>
              <span class="sr-only">{strings.subtasks(subtasks().done, subtasks().total)}</span>
            </span>
          )}
        </Show>
        <Show when={props.comments}>
          {(comments) => (
            <span class="inline-flex items-center gap-1 tabular-nums">
              {commentsIcon()}
              <span aria-hidden="true">{comments()}</span>
              <span class="sr-only">{strings.comments(comments())}</span>
            </span>
          )}
        </Show>
        {props.marks}
        {/* The people sit flush at the end and always show. The "…" appears just before them,
            under the pointer or with focus, over space the line leaves empty: it takes no room,
            so nothing moves or wraps. Touch has no hover: there it always shows, in the line. */}
        <span class="relative ms-auto flex items-center gap-1">
          <Show when={props.menu}>
            <span
              class={cx(
                "flex opacity-0 transition-opacity duration-150 group-hover/card:opacity-100 group-data-key-focus/card:opacity-100 has-[[aria-expanded=true]]:opacity-100 pointer-coarse:opacity-100",
                // Its 24 px overhang the 20 px line by 2 px each way: the card keeps its height.
                cardControl,
                "-my-0.5",
                (props.people?.length ?? 0) > 0 &&
                  "absolute end-full top-1/2 me-1 -translate-y-1/2 pointer-coarse:static pointer-coarse:translate-y-0",
              )}
            >
              {props.menu}
            </span>
          </Show>
          <Show when={props.people?.length}>
            {/* Only pictures: a tap beside the "…" is its own, not lost on them. */}
            <span class="flex pointer-coarse:pointer-events-none">
              <AvatarGroup people={props.people ?? []} max={3} size="xs" />
            </span>
          </Show>
        </span>
      </div>
    </article>
  )
}

// The grip and the "…" are 24 px targets whatever size their buttons are drawn at (WCAG 2.5.8);
// on touch screens `touch-hit` makes their tap area 44 px.
const cardControl = "*:size-6"

// `wrap-anywhere`, not `wrap-break-word`: only it lets a long word (a pasted address) shrink the
// title's own width, so the card stays its column's width instead of growing to the word.
const cardTitle =
  "min-w-0 rounded-sm wrap-anywhere outline-none after:absolute after:-inset-0.5 after:rounded-lg focus-visible:after:outline-2 focus-visible:after:outline-solid focus-visible:after:outline-focus"

/** Where a dragged card will land: a 2 px accent line with a dot at its start. */
export const DropIndicator = (props: { class?: string }) => (
  <div
    class={cx(
      "relative h-0.5 rounded-full bg-accent before:absolute before:-top-0.5 before:-left-1 before:size-1.5 before:rounded-full before:bg-accent",
      props.class,
    )}
    aria-hidden="true"
  />
)

/**
 * A row of columns that scrolls sideways; on phones each column snaps into place. Once scrolled,
 * its start edge fades out, so a column passing under it is not read as cut off mid-word.
 */
export const Board = (props: {
  label: string
  children: JSX.Element
  class?: string
  /**
   * The page shows a strip of column names on phones that names the column in view and carries
   * its menu; the columns then hide their own headers there. Without it, they keep them.
   */
  strip?: boolean
  /** The scroll area, for autoscroll while dragging. */
  ref?: (element: HTMLElement) => void
}) => {
  const [scrolled, setScrolled] = createSignal(false)
  return (
    <section
      ref={(element) => props.ref?.(element)}
      aria-label={props.label}
      onScroll={(event) => setScrolled(event.currentTarget.scrollLeft > 0)}
      class={cx(
        "relative flex min-h-0 snap-x snap-mandatory scroll-px-4 items-start gap-3 overflow-x-auto pb-2 md:snap-none",
        // The fade spans the start padding: 16, 32 or 40 px as the page grows.
        "[--board-fade:--spacing(4)] md:[--board-fade:--spacing(8)] lg:[--board-fade:--spacing(10)]",
        props.class,
      )}
      style={{
        "mask-image": scrolled()
          ? "linear-gradient(to right, transparent, currentcolor var(--board-fade))"
          : undefined,
      }}
    >
      <StripContext.Provider value={props.strip ?? false}>{props.children}</StripContext.Provider>
    </section>
  )
}
