import { memo, useMemo } from "react"
import { useLingui } from "@lingui/react/macro"
import {
  CalendarDays,
  GripVertical,
  ListChecks,
  MessageSquare,
  ArrowDown,
  ArrowUp,
  Equal,
  TriangleAlert,
} from "lucide-react"
import type { DraggableAttributes } from "@dnd-kit/core"
import { useSortable } from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"
import type { Member } from "@audit/domain/identity/schema"
import type { Label } from "@audit/domain/projects/schema"
import type { Priority, TaskCard as TaskCardModel } from "@audit/domain/tasks/schema"
import { Avatar, AvatarFallback } from "@audit/ui/avatar.tsx"
import { Checkbox } from "@audit/ui/checkbox.tsx"
import { allDayDate } from "@audit/web-core/calendar/calendar"
import { EntityActionsButton, EntityContextMenu } from "../actions/entity-menu.tsx"
import type { MoveColumn } from "../actions/types.ts"
import { useTaskText } from "../list/task-labels.ts"
import { initials } from "@audit/web-core/path"
import { useToday } from "../use-me.ts"
import { cardDomId } from "@audit/web-core/board/model"

export interface CardHandlers {
  readonly onToggle: (taskId: string) => void
  readonly onOpen: (card: TaskCardModel) => void
}

const PRIORITY_ICON: Readonly<Record<Exclude<Priority, "none">, typeof ArrowUp>> = {
  low: ArrowDown,
  medium: Equal,
  high: ArrowUp,
  urgent: TriangleAlert,
}

const PRIORITY_TONE: Readonly<Record<Exclude<Priority, "none">, string>> = {
  low: "text-fg-muted",
  medium: "text-fg-muted",
  high: "text-warning",
  urgent: "text-danger",
}

/** Avatars shown before the rest collapse into "+N". */
const AVATAR_LIMIT = 3

/** Card controls show on hover or focus, and always where there is no hover. */
const REVEAL =
  "opacity-0 group-hover/card:opacity-100 group-focus-within/card:opacity-100 [@media(pointer:coarse)]:opacity-100"

/**
 * On touch screens each control is a 44 px target that overhangs the 20 px key row into the card's
 * padding, so the controls share the key's line instead of adding a row of their own.
 */
const TOUCH_TARGET = "[@media(pointer:coarse)]:-my-3 [@media(pointer:coarse)]:size-11"

/** Clicks on the card's own controls must not open the task or start a drag. */
const stop = (event: { stopPropagation: () => void }) => event.stopPropagation()

/**
 * Focuses a card's title, the board's tab stop. A long column renders the card only once it has
 * scrolled it into view, so this tries again for a few frames.
 */
export const focusCardTitle = (taskId: string, attempt = 0) => {
  const title = document
    .getElementById(cardDomId(taskId))
    ?.querySelector<HTMLElement>("[data-card-title]")
  if (title) title.focus()
  else if (attempt < 10) requestAnimationFrame(() => focusCardTitle(taskId, attempt + 1))
}

interface TaskCardBodyProps extends CardHandlers {
  readonly card: TaskCardModel
  readonly labels: ReadonlyMap<string, Label>
  readonly members: ReadonlyMap<string, Member>
  readonly selected: boolean
  /** Some card is selected: every checkbox shows, not only on hover. */
  readonly selecting: boolean
  /**
   * The board's one tab stop: its title takes Tab, then its grip, checkbox and menu. The other
   * cards are reached with the arrow keys.
   */
  readonly tabbable?: boolean
  /** Board columns for "Move to". Omitted on the drag overlay, which has no menus. */
  readonly columns?: ReadonlyArray<MoveColumn>
  /** The sortable's grip; omitted on the drag overlay so it stays inert. */
  readonly grip?: {
    readonly activator: (element: HTMLElement | null) => void
    readonly attributes: DraggableAttributes
  }
}

/**
 * A card: key and priority, title, labels, then due date, subtasks, comments and assignees on one
 * line, and subtask progress along the bottom edge. The grip, checkbox and menu share the key's
 * row and show on hover or focus (always on touch screens and while selecting). Memoised: a drag
 * re-renders every sortable, not every card.
 */
export const TaskCardBody = memo(function TaskCardBody({
  card,
  labels,
  members,
  selected,
  selecting,
  tabbable = false,
  columns,
  grip,
  onToggle,
  onOpen,
}: TaskCardBodyProps) {
  const tabIndex = tabbable ? 0 : -1
  const { t, i18n } = useLingui()
  const { priorities } = useTaskText()
  const done = card.columnCategory === "done" || card.columnCategory === "canceled"
  const today = useToday()
  const overdue = card.dueAt !== null && allDayDate(card.dueAt) < today && !done
  const cardLabels = card.labels.flatMap((id) => labels.get(id) ?? [])
  const shown = card.assignees.slice(0, AVATAR_LIMIT)
  const hidden = card.assignees.length - shown.length
  const reveal = selecting || selected ? "" : REVEAL
  const priority = card.priority === "none" ? null : card.priority
  const PriorityIcon = priority === null ? null : PRIORITY_ICON[priority]
  const footer =
    card.dueAt !== null ||
    card.subtaskCount > 0 ||
    card.commentCount > 0 ||
    card.assignees.length > 0

  const body = (
    <div
      data-selected={selected ? "" : undefined}
      className="group/card relative flex flex-col gap-1.5 overflow-hidden rounded-lg border border-hairline bg-surface p-2.5 text-base text-fg shadow-xs hover:border-line data-selected:border-accent data-selected:ring-1 data-selected:ring-accent"
    >
      {/* First in the DOM so Tab reaches the title before the card's own controls. */}
      <button
        type="button"
        tabIndex={tabIndex}
        onClick={() => onOpen(card)}
        data-card-title=""
        className="order-2 line-clamp-3 rounded-sm text-start font-medium break-words text-fg-strong outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-focus"
      >
        {card.title}
      </button>
      <div className="order-1 flex h-5 items-center gap-1.5 text-xs text-fg-muted">
        <span className="font-mono tabular-nums">{card.key}</span>
        {priority !== null && PriorityIcon !== null && (
          <span className={`inline-flex items-center gap-1 ${PRIORITY_TONE[priority]}`}>
            <PriorityIcon aria-hidden="true" className="size-3.5" />
            {priorities[priority]}
          </span>
        )}
        <span className="ms-auto -me-1 flex items-center">
          {grip === undefined ? null : (
            <Grip
              activator={grip.activator}
              attributes={grip.attributes}
              label={t`Drag ${card.key}`}
              tabIndex={tabIndex}
            />
          )}
          <span
            className={`relative z-10 inline-flex size-6 items-center justify-center ${TOUCH_TARGET} ${reveal}`}
            role="presentation"
            onClick={stop}
            onKeyDown={stop}
            onPointerDown={stop}
          >
            <Checkbox
              checked={selected}
              onCheckedChange={() => onToggle(card.id)}
              aria-label={t`Select ${card.key}`}
              tabIndex={tabIndex}
            />
          </span>
          {columns === undefined ? null : (
            <span
              className={`relative z-10 inline-flex [&>button]:size-6 [@media(pointer:coarse)]:-my-3 [@media(pointer:coarse)]:[&>button]:size-11 ${reveal}`}
              role="presentation"
              onClick={stop}
              onKeyDown={stop}
              onPointerDown={stop}
            >
              <EntityActionsButton
                target={{ kind: "task", task: card, columns }}
                label={t`Actions for ${card.key}`}
                size="icon-sm"
                tabIndex={tabIndex}
              />
            </span>
          )}
        </span>
      </div>
      {cardLabels.length === 0 ? null : (
        <ul aria-label={t`Labels`} className="order-3 flex flex-wrap gap-1">
          {cardLabels.map((label) => (
            <li
              key={label.id}
              className="inline-flex h-5 max-w-full items-center gap-1 rounded-md border border-hairline px-1.5 text-xs text-fg"
            >
              <span
                aria-hidden="true"
                className="size-2 shrink-0 rounded-full"
                style={{ backgroundColor: label.color }}
              />
              <span className="truncate">{label.name}</span>
            </li>
          ))}
        </ul>
      )}
      {footer && (
        <div className="order-4 flex min-h-6 items-center gap-3 text-xs text-fg-muted">
          {card.dueAt === null ? null : (
            <span
              className={`inline-flex items-center gap-1 ${overdue ? "font-medium text-danger" : ""}`}
            >
              <CalendarDays aria-hidden="true" className="size-3.5" />
              <time dateTime={card.dueAt.toISOString()}>
                {new Intl.DateTimeFormat(i18n.locale, {
                  month: "short",
                  day: "numeric",
                  // The due day is stored as UTC midnight.
                  timeZone: "UTC",
                }).format(card.dueAt)}
              </time>
              {overdue ? <span className="sr-only">{t`Overdue`}</span> : null}
            </span>
          )}
          {card.subtaskCount === 0 ? null : (
            <span
              className="inline-flex items-center gap-1 tabular-nums"
              aria-label={t`${card.subtasksDone} of ${card.subtaskCount} subtasks done`}
            >
              <ListChecks aria-hidden="true" className="size-3.5" />
              {card.subtasksDone}/{card.subtaskCount}
            </span>
          )}
          {card.commentCount === 0 ? null : (
            <span
              className="inline-flex items-center gap-1 tabular-nums"
              aria-label={t`${card.commentCount} comments`}
            >
              <MessageSquare aria-hidden="true" className="size-3.5" />
              {card.commentCount}
            </span>
          )}
          {card.assignees.length === 0 ? null : (
            <ul aria-label={t`Assignees`} className="ms-auto flex items-center -space-x-1">
              {shown.map((userId) => {
                const name = members.get(userId)?.displayName ?? t`Unknown user`
                return (
                  <li key={userId} title={name}>
                    <Avatar className="size-6 bg-tint ring-2 ring-surface">
                      <AvatarFallback className="text-[10px]">{initials(name)}</AvatarFallback>
                    </Avatar>
                    <span className="sr-only">{name}</span>
                  </li>
                )
              })}
              {hidden > 0 && (
                <li className="inline-flex size-6 items-center justify-center rounded-full bg-recessed text-[10px] font-medium text-fg ring-2 ring-surface">
                  <span aria-hidden="true">+{hidden}</span>
                  <span className="sr-only">{t`and ${hidden} more`}</span>
                </li>
              )}
            </ul>
          )}
        </div>
      )}
      {card.subtaskCount === 0 ? null : (
        <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-0.5 bg-recessed">
          <span
            className="block h-full bg-accent/70"
            style={{ width: `${Math.round((card.subtasksDone / card.subtaskCount) * 100)}%` }}
          />
        </span>
      )}
    </div>
  )
  return columns === undefined ? (
    body
  ) : (
    <EntityContextMenu target={{ kind: "task", task: card, columns }}>{body}</EntityContextMenu>
  )
})

function Grip({
  activator,
  attributes,
  label,
  tabIndex,
}: {
  readonly activator: (element: HTMLElement | null) => void
  readonly attributes: DraggableAttributes
  readonly label: string
  readonly tabIndex: number
}) {
  return (
    <button
      type="button"
      ref={activator}
      {...attributes}
      tabIndex={tabIndex}
      data-grip
      aria-label={label}
      className={`relative z-10 inline-flex size-6 shrink-0 cursor-grab touch-none items-center justify-center rounded-sm text-fg-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-focus active:cursor-grabbing ${TOUCH_TARGET} ${REVEAL}`}
    >
      <GripVertical aria-hidden="true" className="size-3.5" />
    </button>
  )
}

interface SortableTaskCardProps extends Omit<TaskCardBodyProps, "grip"> {
  readonly columnId: string
  readonly reduced: boolean
  readonly onFocus: (taskId: string) => void
}

/**
 * A card that drags by pointer from anywhere on it (after 5 px, so clicks still open it), by touch
 * from the grip only (the rest of the card scrolls the column), and by keyboard from the grip:
 * the keyboard sensor starts only on its activator, so Enter on the title opens the task.
 */
export function SortableTaskCard({ columnId, reduced, onFocus, ...body }: SortableTaskCardProps) {
  const {
    attributes,
    listeners,
    setActivatorNodeRef,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: body.card.id,
    data: { type: "task", columnId },
  })
  const grip = useMemo(
    () => ({ activator: setActivatorNodeRef, attributes }),
    [setActivatorNodeRef, attributes],
  )

  return (
    <div
      ref={setNodeRef}
      id={cardDomId(body.card.id)}
      data-card-id={body.card.id}
      {...listeners}
      onFocus={() => onFocus(body.card.id)}
      style={{
        transform: CSS.Transform.toString(transform),
        transition: reduced ? undefined : transition,
      }}
      className={`board-card shrink-0 rounded-lg ${isDragging ? "opacity-40" : ""}`}
    >
      <TaskCardBody {...body} grip={grip} />
    </div>
  )
}
