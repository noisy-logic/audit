import CalendarDays from "lucide-solid/icons/calendar-days"
import ChevronsLeftRight from "lucide-solid/icons/chevrons-left-right"
import Ellipsis from "lucide-solid/icons/ellipsis"
import ListChecks from "lucide-solid/icons/list-checks"
import MessageSquare from "lucide-solid/icons/message-square"
import Plus from "lucide-solid/icons/plus"
import { For, Show, type JSX } from "solid-js"
import { AvatarGroup } from "./avatar.tsx"
import { Badge } from "./badge.tsx"
import { IconButton } from "./button.tsx"
import { Menu, type MenuEntry } from "./menu.tsx"
import { card, cx, iconButton, type Tone } from "./recipes.ts"
import { useStrings } from "./strings.tsx"

export type BoardColumnProps = {
  title: string
  count: number
  /** Work-in-progress limit: the count turns red past it. */
  limit?: number
  /** The column menu (rename, set a limit, collapse). */
  entries?: ReadonlyArray<MenuEntry>
  /** "+" in the header: add a card to this column. */
  onAdd?: () => void
  /** A collapsed column is a 40 px strip with its name and count; it expands on click. */
  collapsed?: boolean
  onCollapsedChange?: (collapsed: boolean) => void
  /** Shown when the column has no cards. */
  empty?: JSX.Element
  /** Under the cards, outside their scroll area (a quick add field). */
  footer?: JSX.Element
  /** The cards' scroll area, for a virtual list or autoscroll while dragging. */
  scrollRef?: (element: HTMLDivElement) => void
  children?: JSX.Element
  class?: string
}

/**
 * A board column: an `elevated` tray with a `hairline` ring, a 40 px header (13 px medium muted
 * name, count, limit, add and menu) and its cards below, 8 px apart.
 */
export const BoardColumn = (props: BoardColumnProps) => {
  const strings = useStrings()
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
            "relative flex w-10 shrink-0 flex-col items-center rounded-lg bg-elevated py-1.5 ring-1 ring-hairline",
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
            <span>{props.title}</span>
            {count()}
          </p>
        </section>
      }
    >
      <section
        aria-label={props.title}
        class={cx(
          "group/column relative flex w-72 shrink-0 snap-start flex-col rounded-lg bg-elevated ring-1 ring-hairline max-md:w-column-phone",
          props.class,
        )}
      >
        {/* A double click on the header folds the column (the menu has it too). */}
        {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
        <header
          class="flex h-10 shrink-0 items-center gap-2 ps-3 pe-1.5"
          onDblClick={(event) => {
            if (!(event.target instanceof Element) || event.target.closest("button") === null)
              props.onCollapsedChange?.(true)
          }}
        >
          <h2 class="min-w-0 truncate text-sm font-medium text-fg-subtle">{props.title}</h2>
          <span class={cx("rounded-full px-1.5 text-xs", over() ? "bg-danger-tint" : "bg-tint")}>
            {count()}
          </span>
          {/* Add and the menu show under the pointer and with focus, always on touch screens. */}
          <div class="ms-auto flex items-center opacity-0 group-hover/column:opacity-100 group-focus-within/column:opacity-100 has-[[aria-expanded=true]]:opacity-100 pointer-coarse:opacity-100">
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
        <div
          ref={(element) => props.scrollRef?.(element)}
          class="flex min-h-0 flex-initial flex-col gap-2 overflow-y-auto px-2 pt-0.5 pb-2"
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
          <div class="shrink-0 px-2 pb-2">{props.footer}</div>
        </Show>
        {/* The rest of the column's height: an empty column is a place to drop as tall as the others. */}
        <div class="min-h-0 flex-1" />
      </section>
    </Show>
  )
}

export type Priority = "urgent" | "high" | "medium" | "low"

const priorityBars: Record<Priority, number> = { urgent: 4, high: 3, medium: 2, low: 1 }

/** Priority as signal bars, named for screen readers; urgent is red. */
export const PriorityMark = (props: { priority: Priority }) => {
  const strings = useStrings()
  return (
    <span
      role="img"
      aria-label={strings.priority(props.priority)}
      class={cx(
        "inline-flex h-3 items-end gap-px",
        props.priority === "urgent" ? "text-danger" : "text-fg-subtle",
      )}
    >
      <For each={[1, 2, 3, 4]}>
        {(bar) => (
          <span
            class={cx(
              "w-0.5 rounded-full bg-current",
              ["h-1", "h-1.5", "h-2", "h-3"][bar - 1],
              bar > priorityBars[props.priority] && "opacity-25",
            )}
          />
        )}
      </For>
    </span>
  )
}

export type BoardCardProps = {
  /** The task key (`WEB-128`). */
  taskKey: string
  title: string
  /** Where the title links to. */
  href?: string
  /**
   * Makes the title a button that opens the card in place (a side panel) instead of a link; the
   * attributes carry its handlers, focus order and data hooks.
   */
  titleButton?: JSX.ButtonHTMLAttributes<HTMLButtonElement> & Record<`data-${string}`, string>
  /** The card's "…" menu, at the end of its facts line; shown under the pointer and with focus. */
  menu?: JSX.Element
  /** A select box on the card's start edge: shown while `selecting`, or under the pointer there. */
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
  checklist?: { done: number; total: number }
  /** Chosen (opened in the side panel, or part of a selection). */
  selected?: boolean
  /** Lifted while it is being dragged. */
  dragging?: boolean
  class?: string
}

/**
 * A task card: white, `line` ring, the smallest shadow, 12 px padding, 14 px title first. The title
 * is the card's link and covers the whole card; key, priority and facts share one 20 px line below.
 */
export const BoardCard = (props: BoardCardProps) => {
  const strings = useStrings()
  return (
    <article
      data-selected={props.selected || undefined}
      data-dragging={props.dragging || undefined}
      class={cx(
        card,
        "group/card relative flex flex-col gap-2 p-3 hover:bg-tint data-selected:bg-tint data-selected:ring-2 data-selected:ring-focus",
        "data-dragging:rotate-1 data-dragging:shadow-lg",
        props.class,
      )}
    >
      <div class="flex items-start gap-2">
        <h3 class="min-w-0 flex-1 text-base font-medium text-fg-strong">
          {/* The title covers the card, so the whole card opens the task; other controls sit above it. */}
          <Show
            when={props.titleButton}
            fallback={
              <a href={props.href} class={cardTitle}>
                {props.title}
              </a>
            }
          >
            {(attributes) => (
              <button type="button" {...attributes()} class={cx(cardTitle, "text-start")}>
                {props.title}
              </button>
            )}
          </Show>
        </h3>
        {/* While a selection is being made every card shows its box, before the title (after it
            in the tab order: the title stays the card's first stop). */}
        <Show when={props.selecting && props.select}>
          <div class="relative z-10 order-first flex h-5 shrink-0 items-center">{props.select}</div>
        </Show>
      </div>
      <Show when={props.grip}>
        <div class="absolute end-1.5 top-1.5 z-10 has-focus-visible:rounded-md has-focus-visible:bg-surface has-focus-visible:shadow-lg has-focus-visible:ring-1 has-focus-visible:ring-line">
          {props.grip}
        </div>
      </Show>
      <Show when={props.tags?.length}>
        <div class="flex flex-wrap gap-1">
          <For each={props.tags}>{(tag) => <Badge tone={tag.tone}>{tag.label}</Badge>}</For>
        </div>
      </Show>
      <div class="flex min-h-5 flex-wrap items-center gap-x-3 gap-y-1 text-xs whitespace-nowrap text-fg-subtle">
        <span class="font-mono tabular-nums">{props.taskKey}</span>
        <Show when={props.priority}>{(priority) => <PriorityMark priority={priority()} />}</Show>
        <Show when={props.due}>
          {(due) => (
            <span
              class={cx(
                "inline-flex items-center gap-1 tabular-nums",
                due().overdue && "font-medium text-danger",
              )}
            >
              <CalendarDays size={12} aria-hidden="true" />
              {due().text}
              <Show when={due().overdue}>
                <span class="sr-only">, {strings.overdue}</span>
              </Show>
            </span>
          )}
        </Show>
        <Show when={props.checklist}>
          {(checklist) => (
            <span class="inline-flex items-center gap-1 tabular-nums">
              <ListChecks size={12} aria-hidden="true" />
              <span aria-hidden="true">
                {checklist().done}/{checklist().total}
              </span>
              <span class="sr-only">{strings.checklist(checklist().done, checklist().total)}</span>
            </span>
          )}
        </Show>
        <Show when={props.comments}>
          {(comments) => (
            <span class="inline-flex items-center gap-1 tabular-nums">
              <MessageSquare size={12} aria-hidden="true" />
              <span aria-hidden="true">{comments()}</span>
              <span class="sr-only">{strings.comments(comments())}</span>
            </span>
          )}
        </Show>
        {/* The people sit flush at the end; under the pointer or with focus the "…" takes their
            place, so nothing on the line moves. Touch has no hover: there the menu sits beside them. */}
        <span class="relative ms-auto flex items-center gap-1">
          <Show when={props.people?.length}>
            <span
              class={cx(
                "flex transition-opacity duration-150",
                props.menu !== undefined &&
                  "group-hover/card:opacity-0 group-focus-within/card:opacity-0 group-has-[[aria-expanded=true]]/card:opacity-0 pointer-coarse:opacity-100!",
              )}
            >
              <AvatarGroup people={props.people ?? []} max={3} size="xs" />
            </span>
          </Show>
          <Show when={props.menu}>
            <span class="absolute end-0 top-1/2 flex -translate-y-1/2 opacity-0 transition-opacity duration-150 group-hover/card:opacity-100 group-focus-within/card:opacity-100 has-[[aria-expanded=true]]:opacity-100 pointer-coarse:static pointer-coarse:translate-y-0 pointer-coarse:opacity-100">
              {props.menu}
            </span>
          </Show>
        </span>
      </div>
    </article>
  )
}

const cardTitle =
  "rounded-sm outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:outline-2 focus-visible:after:outline-solid focus-visible:after:outline-focus"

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

/** A row of columns that scrolls sideways; on phones each column snaps into place. */
export const Board = (props: {
  label: string
  children: JSX.Element
  class?: string
  /** The scroll area, for autoscroll while dragging. */
  ref?: (element: HTMLElement) => void
}) => (
  <section
    ref={(element) => props.ref?.(element)}
    aria-label={props.label}
    class={cx(
      "relative flex min-h-0 snap-x snap-mandatory scroll-px-4 items-start gap-3 overflow-x-auto pb-2 md:snap-none",
      props.class,
    )}
  >
    {props.children}
  </section>
)
