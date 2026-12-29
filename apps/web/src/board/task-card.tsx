import { shortTaskRef } from "@audit/domain/projects/refs"
import type { TaskCard } from "@audit/domain/tasks/schema"
import { BoardCard } from "@audit/kit/board"
import { iconCopies } from "@audit/kit/icon-copy.ts"
import { cx, iconButton } from "@audit/kit/recipes.ts"
import { taskPageHref } from "@audit/web-core/entity-links"
import { t } from "@lingui/core/macro"
import Ellipsis from "lucide-solid/icons/ellipsis"
import GripVertical from "lucide-solid/icons/grip-vertical"
import Check from "lucide-solid/icons/check"
import { Show } from "solid-js"
import { dueLabel } from "./dates.ts"
import { TaskMarks } from "./task-marks.tsx"

// On every card: copied, not built anew for each card.
const gripIcon = iconCopies(GripVertical, 14)
const menuIcon = iconCopies(Ellipsis, 14)

export interface TaskCardViewProps {
  readonly task: TaskCard
  /** The card's name: `#34` on its board (the default), `engineering#34` where projects mix. */
  readonly name?: string
  /** A line above the title: its project's name where projects mix. */
  readonly context?: string
  /** The card's outer element. */
  readonly ref?: (element: HTMLDivElement) => void
  /** Names of the assignees, by user id. */
  readonly people: (userIds: ReadonlyArray<string>) => ReadonlyArray<{ name: string }>
  /** Names of the labels, by label id. */
  readonly labelNames: (labelIds: ReadonlyArray<string>) => ReadonlyArray<string>
  /** The card is the board's tab stop (one card is). */
  readonly active: boolean
  readonly selected: boolean
  /** Some card of the board is selected: every card shows its select box. */
  readonly selecting: boolean
  /** Open in the side panel. */
  readonly open: boolean
  /** Carried in a drag: it stays in place, faded. */
  readonly carried: boolean
  readonly editable: boolean
  /** The board's menu is open for this card. */
  readonly menuOpen: boolean
  /** "…" was pressed: the board's menu opens under it (`fromKeyboard`: on its first item). */
  readonly onMenu: (anchor: HTMLElement, fromKeyboard: boolean) => void
  /** The menu is about to open (right click or "…"): the task's details may be fetched. */
  readonly onMenuOpen: () => void
  readonly onOpen: (event: MouseEvent) => void
  readonly onFocus: () => void
  readonly onTitleKey: (event: KeyboardEvent) => void
  readonly onSelectedChange: (selected: boolean) => void
  readonly onPress: (event: PointerEvent, item: HTMLElement) => void
  readonly onGripKey: (event: KeyboardEvent) => void
  readonly onGripBlur: () => void
}

/** Tags shown on a card before "+N". */
const SHOWN_TAGS = 3

/**
 * A card of the board: the kit's card (title first; key, priority, due date and counts on one
 * line) with a grip, a select box and "…", which show on hover and focus. The title opens the
 * task; "…", right click and Shift+F10 open the board's one menu for this card.
 */
export const TaskCardView = (props: TaskCardViewProps) => {
  let item: HTMLDivElement | undefined
  const tags = () => {
    const all = [...props.labelNames(props.task.labels), ...props.task.tags.map((tag) => `#${tag}`)]
    return [
      ...all.slice(0, SHOWN_TAGS).map((label) => ({ label })),
      ...(all.length > SHOWN_TAGS ? [{ label: `+${all.length - SHOWN_TAGS}` }] : []),
    ]
  }
  const tabIndex = () => (props.active ? 0 : -1)
  const name = () => props.name ?? shortTaskRef(props.task.number)
  // Small on touch screens too, so the card stays compact; the tap target is an invisible 44 px,
  // above the avatars beside it.
  const control = cx(
    iconButton("ghost", "xs"),
    "pointer-coarse:z-10 pointer-coarse:min-h-0! pointer-coarse:min-w-0! touch-hit",
  )
  return (
    <div
      ref={(element) => {
        item = element
        props.ref?.(element)
      }}
      data-task-id={props.task.id}
      class={cx("rounded-lg", props.carried && "opacity-40")}
      onPointerDown={(event) => {
        if (
          !props.editable ||
          (event.target instanceof Element && event.target.closest("[data-control]") !== null)
        )
          return
        props.onPress(event, item as HTMLElement)
      }}
      onContextMenu={() => props.onMenuOpen()}
    >
      <BoardCard
        // Short also where projects are mixed: the project's name is on the card's first line.
        taskRef={shortTaskRef(props.task.number)}
        title={props.task.title}
        selected={props.selected || props.open}
        priority={props.task.priority === "none" ? undefined : props.task.priority}
        due={dueLabel(props.task)}
        people={props.people(props.task.assignees)}
        comments={props.task.commentCount}
        parent={
          [
            props.context,
            props.task.parentNumber === null
              ? undefined
              : t`Subtask of ${shortTaskRef(props.task.parentNumber)}`,
          ]
            .filter((part) => part !== undefined)
            .join(" · ") || undefined
        }
        subtasks={
          props.task.subtaskCount > 0
            ? { done: props.task.subtasksDone, total: props.task.subtaskCount }
            : undefined
        }
        tags={tags()}
        marks={<TaskMarks taskId={props.task.id} />}
        titleButton={{
          id: `board-card-${props.task.id}`,
          tabIndex: tabIndex(),
          "data-card-title": "",
          "aria-current": props.open ? "true" : undefined,
          onFocus: () => props.onFocus(),
          onKeyDown: (event) => props.onTitleKey(event),
          onClick: (event: MouseEvent) => props.onOpen(event),
          // A middle click opens the task's page in a new tab, as on a link; Ctrl+click selects.
          onMouseDown: (event: MouseEvent) => {
            if (event.button === 1) event.preventDefault()
          },
          onAuxClick: (event: MouseEvent) => {
            if (event.button !== 1) return
            event.preventDefault()
            window.open(taskPageHref(props.task), "_blank", "noopener")
          },
        }}
        selecting={props.selecting && props.editable}
        grip={
          <Show when={props.editable}>
            {/* Mouse and touch drag the whole card; the grip is the keyboard's and screen readers' handle. */}
            <button
              type="button"
              data-control=""
              data-grip=""
              data-grip-for={props.task.id}
              tabIndex={tabIndex()}
              aria-label={t`Drag ${name()}`}
              aria-roledescription={t`draggable card`}
              class={cx(control, "sr-only focus-visible:not-sr-only")}
              onKeyDown={(event) => props.onGripKey(event)}
              onBlur={() => props.onGripBlur()}
            >
              {gripIcon()}
            </button>
          </Show>
        }
        select={
          <button
            type="button"
            role="checkbox"
            data-control=""
            tabIndex={tabIndex()}
            aria-checked={props.selected}
            aria-label={t`Select ${name()}`}
            class={cx(
              "flex size-4 items-center justify-center rounded-sm text-checked-fg ring-1 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-focus forced-colors:border pointer-coarse:size-5 touch-hit",
              props.selected ? "bg-checked ring-checked" : "bg-surface ring-control",
            )}
            onClick={() => props.onSelectedChange(!props.selected)}
          >
            <Show when={props.selected}>
              <Check size={12} stroke-width={3} aria-hidden="true" />
            </Show>
          </button>
        }
        menu={
          <button
            type="button"
            data-control=""
            tabIndex={tabIndex()}
            aria-label={t`Actions for ${name()}`}
            aria-haspopup="menu"
            aria-expanded={props.menuOpen}
            class={control}
            onClick={(event) => {
              props.onMenuOpen()
              // A click from Enter or Space has no pointer behind it.
              props.onMenu(event.currentTarget, event.detail === 0)
            }}
          >
            {menuIcon()}
          </button>
        }
      />
    </div>
  )
}
