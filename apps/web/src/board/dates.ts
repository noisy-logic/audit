import type { TaskCard } from "@audit/domain/tasks/schema"
import { i18n } from "@audit/web-core/i18n"

const formats = new Map<string, Intl.DateTimeFormat>()

/** Day-only dates are stored at UTC midnight: they are read and shown in UTC. */
const format = (withYear: boolean) => {
  const key = `${i18n.locale}|${withYear}`
  let found = formats.get(key)
  if (found === undefined) {
    found = new Intl.DateTimeFormat(i18n.locale, {
      day: "numeric",
      month: "short",
      ...(withYear ? { year: "numeric" } : {}),
      timeZone: "UTC",
    })
    formats.set(key, found)
  }
  return found
}

/** A due date as cards show it: "14 Mar", with the year only when it is not this year. */
export const shortDay = (date: Date, now: Date = new Date()): string =>
  format(date.getUTCFullYear() !== now.getUTCFullYear()).format(date)

/** Whether a day-only date is before today. */
export const isPast = (date: Date, now: Date = new Date()): boolean =>
  date.getTime() < Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())

/** The card's due date, red once it passed while the task is still open. */
export const dueLabel = (task: TaskCard, now: Date = new Date()) =>
  task.dueAt === null
    ? undefined
    : {
        text: shortDay(task.dueAt, now),
        overdue:
          task.completedAt === null &&
          task.columnCategory !== "done" &&
          task.columnCategory !== "canceled" &&
          isPast(task.dueAt, now),
      }
