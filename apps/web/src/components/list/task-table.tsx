import { useLingui } from "@lingui/react/macro"
import { Link } from "@tanstack/react-router"
import { Fragment, type KeyboardEvent, type MouseEvent } from "react"
import { CalendarDays, ListChecks } from "lucide-react"
import type { Member } from "@audit/domain/identity/schema"
import type { Label } from "@audit/domain/projects/schema"
import type { TaskCard, TaskGroup } from "@audit/domain/tasks/schema"
import { Avatar, AvatarFallback } from "@audit/ui/avatar.tsx"
import { Checkbox } from "@audit/ui/checkbox.tsx"
import { Skeleton } from "@audit/ui/skeleton.tsx"
import {
  Table,
  TableActionsCell,
  TableActionsHead,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@audit/ui/table.tsx"
import { Pending } from "../feedback.tsx"
import { allDayDate } from "@audit/web-core/calendar/calendar"
import { taskHref } from "@audit/web-core/entity-links"
import { EntityActionsButton, EntityContextMenu } from "../actions/entity-menu.tsx"
import type { MoveColumn } from "../actions/types.ts"
import { taskNumber } from "@audit/web-core/board/model"
import { useTaskText } from "./task-labels.ts"
import { initials } from "@audit/web-core/path"
import { useToday } from "../use-me.ts"

const CATEGORY_DOT: Readonly<Record<TaskCard["columnCategory"], string>> = {
  backlog: "border border-fg-muted",
  todo: "border-2 border-fg-muted",
  in_progress: "bg-warning",
  done: "bg-success",
  canceled: "bg-fg-muted/50",
}

const PRIORITY_TONE: Readonly<Record<TaskCard["priority"], string>> = {
  none: "text-fg-muted",
  low: "text-fg-muted",
  medium: "text-fg",
  high: "text-warning",
  urgent: "font-medium text-danger",
}

/** A plain left click opens the side panel; modified clicks keep the link's own behaviour. */
const plainClick = (event: MouseEvent) =>
  event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey

export interface TaskTableProps {
  /** Names the table for screen readers. */
  readonly label: string
  readonly groups: ReadonlyArray<TaskGroup>
  /** Shows a header row above each group. */
  readonly showHeaders: boolean
  readonly members: ReadonlyMap<string, Member>
  readonly labels?: ReadonlyMap<string, Label>
  /** Board columns for the row menu's "Move to". */
  readonly columns?: ReadonlyArray<MoveColumn>
  readonly selected: ReadonlySet<string>
  readonly onSelectedChange: (ids: ReadonlySet<string>) => void
  /** Opens a task in place (side panel); without it a row's link opens the task page. */
  readonly onOpen?: (task: TaskCard) => void
}

/**
 * Tasks as a table: select, key, title with labels, status, priority, assignees and due date, and
 * each row's menu. ArrowUp/Down move between rows, Home/End jump to the ends. Below 640 px every
 * row is a stacked item: title first, the rest on one line under it.
 */
export function TaskTable({
  label,
  groups,
  showHeaders,
  members,
  labels,
  columns,
  selected,
  onSelectedChange,
  onOpen,
}: TaskTableProps) {
  const { t } = useLingui()
  const tasks = groups.flatMap((group) => group.tasks)
  const allSelected = tasks.length > 0 && tasks.every((task) => selected.has(task.id))
  const someSelected = !allSelected && tasks.some((task) => selected.has(task.id))

  const toggle = (id: string) => {
    const next = new Set(selected)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    onSelectedChange(next)
  }

  const onRowKeyDown = (event: KeyboardEvent<HTMLAnchorElement>) => {
    const links = [
      ...(event.currentTarget.closest("table")?.querySelectorAll<HTMLElement>("[data-task-link]") ??
        []),
    ]
    const index = links.indexOf(event.currentTarget)
    const target =
      event.key === "ArrowDown"
        ? links[index + 1]
        : event.key === "ArrowUp"
          ? links[index - 1]
          : event.key === "Home"
            ? links[0]
            : event.key === "End"
              ? links.at(-1)
              : undefined
    if (target === undefined) return
    event.preventDefault()
    target.focus()
  }

  return (
    <Table stacked aria-label={label}>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead className="w-10 ps-3 pe-0">
            <Checkbox
              checked={allSelected}
              indeterminate={someSelected}
              disabled={tasks.length === 0}
              onCheckedChange={(checked) =>
                onSelectedChange(checked ? new Set(tasks.map((task) => task.id)) : new Set())
              }
              aria-label={t`Select all tasks`}
            />
          </TableHead>
          <TableHead className="w-px">{t`Key`}</TableHead>
          <TableHead className="w-full">{t`Title`}</TableHead>
          <TableHead className="w-px max-md:hidden">{t`Status`}</TableHead>
          <TableHead className="w-px max-lg:hidden">{t`Priority`}</TableHead>
          <TableHead className="w-px max-lg:hidden">{t`Assignees`}</TableHead>
          <TableHead className="w-px">{t`Due`}</TableHead>
          <TableActionsHead label={t`Actions`} />
        </TableRow>
      </TableHeader>
      <TableBody>
        {groups.map((group) => (
          <Fragment key={group.key}>
            {showHeaders && (
              <TableRow className="bg-elevated hover:bg-elevated max-sm:py-2">
                <TableHead
                  colSpan={8}
                  scope="colgroup"
                  className="h-8 text-xs font-semibold text-fg-strong max-sm:h-auto max-sm:px-0"
                >
                  {group.label}{" "}
                  <span className="font-normal text-fg-muted tabular-nums">
                    {group.tasks.length}
                  </span>
                </TableHead>
              </TableRow>
            )}
            {group.tasks.map((task) => (
              <TaskRow
                key={task.id}
                task={task}
                members={members}
                labels={labels}
                columns={columns}
                selected={selected.has(task.id)}
                onToggle={toggle}
                onOpen={onOpen}
                onKeyDown={onRowKeyDown}
              />
            ))}
          </Fragment>
        ))}
      </TableBody>
    </Table>
  )
}

function TaskRow({
  task,
  members,
  labels,
  columns,
  selected,
  onToggle,
  onOpen,
  onKeyDown,
}: {
  readonly task: TaskCard
  readonly members: ReadonlyMap<string, Member>
  readonly labels: ReadonlyMap<string, Label> | undefined
  readonly columns: ReadonlyArray<MoveColumn> | undefined
  readonly selected: boolean
  readonly onToggle: (id: string) => void
  readonly onOpen: ((task: TaskCard) => void) | undefined
  readonly onKeyDown: (event: KeyboardEvent<HTMLAnchorElement>) => void
}) {
  const { t, i18n } = useLingui()
  const { priorities, categories } = useTaskText()
  const today = useToday()
  const done = task.columnCategory === "done" || task.columnCategory === "canceled"
  const overdue = task.dueAt !== null && !done && allDayDate(task.dueAt) < today
  const taskLabels = task.labels.flatMap((id) => labels?.get(id) ?? [])
  const names = task.assignees.map((id) => members.get(id)?.displayName ?? t`Unknown user`)
  const due =
    task.dueAt === null ? null : (
      <time
        dateTime={task.dueAt.toISOString()}
        className={`inline-flex items-center gap-1 tabular-nums ${overdue ? "font-medium text-danger" : ""}`}
      >
        <CalendarDays aria-hidden="true" className="size-3.5 sm:hidden" />
        {new Intl.DateTimeFormat(i18n.locale, {
          month: "short",
          day: "numeric",
          // The due day is stored as UTC midnight.
          timeZone: "UTC",
        }).format(task.dueAt)}
        {overdue && <span className="sr-only">{t`Overdue`}</span>}
      </time>
    )

  return (
    <EntityContextMenu target={{ kind: "task", task, columns }}>
      <TableRow aria-selected={selected}>
        <TableCell className="w-10 ps-3 pe-0 max-sm:absolute max-sm:start-3 max-sm:top-3.5">
          <Checkbox
            checked={selected}
            onCheckedChange={() => onToggle(task.id)}
            aria-label={t`Select ${task.key}`}
          />
        </TableCell>
        <TableCell className="font-mono text-xs text-fg-muted tabular-nums max-sm:hidden">
          {task.key}
        </TableCell>
        <TableCell className="whitespace-normal max-sm:ps-8!">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <Link
              to={taskHref(task.projectKey, taskNumber(task.key))}
              data-task-link=""
              onKeyDown={onKeyDown}
              onClick={(event) => {
                if (onOpen === undefined || !plainClick(event)) return
                event.preventDefault()
                onOpen(task)
              }}
              className="min-w-0 rounded-sm font-medium text-fg-strong hover:underline focus-visible:outline-2 focus-visible:outline-focus sm:truncate"
            >
              <span className="me-1.5 font-mono text-xs font-normal text-fg-muted sm:hidden">
                {task.key}
              </span>
              {task.title}
            </Link>
            {taskLabels.map((label) => (
              <span
                key={label.id}
                className="inline-flex h-5 items-center gap-1 rounded-md border border-hairline px-1.5 text-xs text-fg"
              >
                <span
                  aria-hidden="true"
                  className="size-2 rounded-full"
                  style={{ backgroundColor: label.color }}
                />
                {label.name}
              </span>
            ))}
            {task.subtaskCount > 0 && (
              <span
                className="inline-flex items-center gap-1 text-xs text-fg-muted tabular-nums"
                aria-label={t`${task.subtasksDone} of ${task.subtaskCount} subtasks done`}
              >
                <ListChecks aria-hidden="true" className="size-3.5" />
                {task.subtasksDone}/{task.subtaskCount}
              </span>
            )}
          </div>
          {/* Phones: the other columns as one line under the title. */}
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted sm:hidden">
            <StatusText category={task.columnCategory} label={categories[task.columnCategory]} />
            {task.priority !== "none" && (
              <span className={PRIORITY_TONE[task.priority]}>{priorities[task.priority]}</span>
            )}
            {due}
            {names.length > 0 && <span className="truncate">{names.join(", ")}</span>}
          </div>
        </TableCell>
        <TableCell label={t`Status`} className="max-md:hidden max-sm:hidden">
          <StatusText category={task.columnCategory} label={categories[task.columnCategory]} />
        </TableCell>
        <TableCell
          label={t`Priority`}
          className={`max-lg:hidden max-sm:hidden ${PRIORITY_TONE[task.priority]}`}
        >
          {task.priority === "none" ? (
            <span className="text-fg-muted">—</span>
          ) : (
            priorities[task.priority]
          )}
        </TableCell>
        <TableCell label={t`Assignees`} className="max-lg:hidden max-sm:hidden">
          {names.length === 0 ? (
            <span className="text-fg-muted">—</span>
          ) : (
            <ul className="flex items-center -space-x-1" aria-label={names.join(", ")}>
              {names.slice(0, 3).map((name, index) => (
                <li key={task.assignees[index]} title={name}>
                  <Avatar className="size-6 bg-tint ring-2 ring-surface">
                    <AvatarFallback className="text-[10px]">{initials(name)}</AvatarFallback>
                  </Avatar>
                </li>
              ))}
              {names.length > 3 && (
                <li className="inline-flex size-6 items-center justify-center rounded-full bg-recessed text-[10px] font-medium ring-2 ring-surface">
                  +{names.length - 3}
                </li>
              )}
            </ul>
          )}
        </TableCell>
        <TableCell label={t`Due`} className="max-sm:hidden">
          {due ?? <span className="text-fg-muted">—</span>}
        </TableCell>
        <TableActionsCell>
          <EntityActionsButton
            target={{ kind: "task", task, columns }}
            label={t`Actions for ${task.key}`}
            size="icon-sm"
          />
        </TableActionsCell>
      </TableRow>
    </EntityContextMenu>
  )
}

function StatusText({
  category,
  label,
}: {
  readonly category: TaskCard["columnCategory"]
  readonly label: string
}) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span
        aria-hidden="true"
        className={`size-2.5 shrink-0 rounded-full ${CATEGORY_DOT[category]}`}
      />
      {label}
    </span>
  )
}

/** Rows the table's size while it loads, so the page does not jump. */
export function TaskTableSkeleton({ rows = 8 }: { readonly rows?: number }) {
  return (
    <Pending>
      <div aria-busy="true" className="divide-y divide-hairline">
        <div className="h-9 bg-elevated" />
        {Array.from({ length: rows }, (_, index) => (
          <div key={index} className="flex items-center gap-3 px-3 py-3">
            <Skeleton className="size-4" />
            <Skeleton className="h-4 w-16" />
            <Skeleton className="h-4 flex-1" />
            <Skeleton className="h-4 w-20 max-sm:hidden" />
          </div>
        ))}
      </div>
    </Pending>
  )
}
