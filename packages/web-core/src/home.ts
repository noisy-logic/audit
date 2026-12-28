/**
 * What the home page shows a person, worked out from reads other screens make too: their open
 * tasks by due date, what waits for them in the inbox, their projects by what changed last.
 */
import type { UserId } from "@audit/domain/ids"
import type { Notification } from "@audit/domain/notifications/schema"
import type { ProjectSummary } from "@audit/domain/projects/schema"
import type { MyTasksFilter, TaskCard } from "@audit/domain/tasks/schema"
import { groupByItem, type InboxGroup } from "./inbox.ts"
import { type ListSort, myTasksListQuery } from "./tasks/mine.ts"
import { dateOfDay, today as todayOf } from "./time.ts"

/** Open tasks of the person, the soonest due first: the order My tasks' list has by default. */
export const HOME_TASK_ORDER: ListSort = { sort: "due", dir: "asc" }

export const homeTasksFilter = (me: UserId): MyTasksFilter => ({ assigneeId: me, completed: false })

/** The person's open tasks, a page of them, soonest due first; undated ones last. */
export const homeTasksQuery = (me: UserId) => myTasksListQuery(homeTasksFilter(me), HOME_TASK_ORDER)

/** How many days ahead "due soon" looks, today included. */
export const DUE_SOON_DAYS = 7

const DAY_MS = 86_400_000

export interface DueTasks {
  readonly overdue: ReadonlyArray<TaskCard>
  readonly today: ReadonlyArray<TaskCard>
  /** Due after today and within `DUE_SOON_DAYS`. */
  readonly soon: ReadonlyArray<TaskCard>
  /** Open tasks due later or without a date. */
  readonly later: number
}

/**
 * Splits open tasks (soonest due first) by when they are due: a due date is a day, the same for
 * everyone; today is the person's.
 */
export const dueTasks = (tasks: ReadonlyArray<TaskCard>, now: Date = new Date()): DueTasks => {
  const today = dateOfDay(todayOf(now)).getTime()
  const overdue: TaskCard[] = []
  const dueToday: TaskCard[] = []
  const soon: TaskCard[] = []
  let later = 0
  for (const task of tasks) {
    if (task.completedAt !== null) continue
    const due = task.dueAt?.getTime()
    if (due === undefined || due >= today + DUE_SOON_DAYS * DAY_MS) later++
    else if (due < today) overdue.push(task)
    else if (due < today + DAY_MS) dueToday.push(task)
    else soon.push(task)
  }
  return { overdue, today: dueToday, soon, later }
}

/**
 * Kinds that ask nothing of the person, or that the tasks section shows already: they stay in the
 * inbox, out of "Mentions and replies".
 */
const NOT_WAITING: Readonly<Record<string, true>> = {
  task_due_soon: true,
  task_overdue: true,
  task_unassigned: true,
  task_changed: true,
  account_linked: true,
  identity_linked: true,
}

/** Unread items of the open inbox that wait for the person: mentions, assignments, replies… */
export const waitingForYou = (
  notifications: ReadonlyArray<Notification>,
): ReadonlyArray<InboxGroup> =>
  groupByItem(
    notifications.filter(
      (notification) => notification.readAt === null && NOT_WAITING[notification.kind] !== true,
    ),
  )

/** Unread notifications per project, by the project their payload names. */
export const unreadByProject = (
  notifications: ReadonlyArray<Notification>,
): ReadonlyMap<string, number> => {
  const counts = new Map<string, number>()
  for (const notification of notifications) {
    const projectId = notification.payload["projectId"]
    if (notification.readAt !== null || typeof projectId !== "string") continue
    counts.set(projectId, (counts.get(projectId) ?? 0) + 1)
  }
  return counts
}

/**
 * The person's active projects for the home page: pinned ones first in their pinned order, then
 * the rest by their last change, newest first. Projects known only by their existence stay out.
 */
export const homeProjects = (
  projects: ReadonlyArray<ProjectSummary>,
  pinned: ReadonlyArray<string>,
): ReadonlyArray<ProjectSummary> => {
  const open = projects.filter((project) => !project.metadataOnly && project.status === "active")
  const pinRank = new Map(pinned.map((id, index) => [id, index]))
  const changed = (project: ProjectSummary) => project.activity?.lastActivityAt.getTime() ?? 0
  return open.toSorted((a, b) => {
    const pinA = pinRank.get(a.id)
    const pinB = pinRank.get(b.id)
    if (pinA !== undefined || pinB !== undefined) {
      if (pinA === undefined) return 1
      if (pinB === undefined) return -1
      return pinA - pinB
    }
    return changed(b) - changed(a)
  })
}
