import type { TaskCard } from "@audit/domain/tasks/schema"
import { formatShortDay } from "@audit/web-core/format"

/** Whether a day-only date is before today. */
export const isPast = (date: Date, now: Date = new Date()): boolean =>
  date.getTime() < Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())

/** The card's due date, red once it passed while the task is still open. */
export const dueLabel = (task: TaskCard, now: Date = new Date()) =>
  task.dueAt === null
    ? undefined
    : {
        text: formatShortDay(task.dueAt, now),
        overdue:
          task.completedAt === null &&
          task.columnCategory !== "done" &&
          task.columnCategory !== "canceled" &&
          isPast(task.dueAt, now),
      }
