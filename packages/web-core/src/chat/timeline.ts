import type { Message } from "@audit/domain/chat/schema"
import { addDays, dayOf, formatDay, today } from "../time.ts"

/** Messages this close together from one author read as one group: one avatar and name. */
const GROUP_GAP_MS = 5 * 60 * 1000

/** Whether `message` continues `previous`'s group: same author, both live, a few minutes apart. */
export const continuesGroup = (previous: Message | undefined, message: Message): boolean =>
  previous !== undefined &&
  previous.author.id === message.author.id &&
  previous.deletedAt === null &&
  message.deletedAt === null &&
  new Date(message.createdAt).getTime() - new Date(previous.createdAt).getTime() < GROUP_GAP_MS

export type Row =
  | { readonly kind: "intro" }
  | { readonly kind: "divider" }
  | { readonly kind: "day"; readonly day: string; readonly label: string }
  | { readonly kind: "message"; readonly message: Message; readonly compact: boolean }

export interface DayLabels {
  readonly today: string
  readonly yesterday: string
}

/** Calendar-day label in the profile's zone: Today, Yesterday, or the full date. */
export const dayLabel = (day: string, current: string, labels: DayLabels): string => {
  if (day === current) return labels.today
  if (day === addDays(current, -1)) return labels.yesterday
  return formatDay(day, { dateStyle: "full" })
}

/**
 * The timeline's rows: the channel's start (once no older page is left), a separator at each
 * calendar-day change, the "New" divider before the first message after `lastReadId` written by
 * someone other than `meId` (what you send yourself is never new to you), and the messages, each
 * marked `compact` when it continues the previous author's group.
 */
export const buildRows = (
  messages: ReadonlyArray<Message>,
  lastReadId: string | null,
  meId: string,
  labels: DayLabels,
  atStart: boolean,
): Row[] => {
  const rows: Row[] = atStart ? [{ kind: "intro" }] : []
  if (messages.length === 0) return rows
  const index = lastReadId === null ? -1 : messages.findIndex((m) => m.id === lastReadId)
  const dividerAt = messages.findIndex(
    (message, position) => position > index && message.author.id !== meId,
  )
  const current = today()
  let previousDay: string | null = null
  let previous: Message | undefined
  messages.forEach((message, position) => {
    let breaks = false
    if (position === dividerAt) {
      rows.push({ kind: "divider" })
      breaks = true
    }
    const day = dayOf(message.createdAt)
    if (day !== previousDay) {
      rows.push({ kind: "day", day, label: dayLabel(day, current, labels) })
      previousDay = day
      breaks = true
    }
    const compact = !breaks && continuesGroup(previous, message)
    rows.push({ kind: "message", message, compact })
    previous = message
  })
  return rows
}

/**
 * How many of the rows that came at the end of the timeline (from the last one back to the first
 * `isOld`) are someone else's messages: what the Jump button counts as new below. What the person
 * sends, from here or from another device, and day separators never count.
 */
export const newFromOthers = (
  rows: ReadonlyArray<Row | { readonly kind: "outgoing" }>,
  isOld: (index: number) => boolean,
  meId: string,
): number => {
  let count = 0
  for (let index = rows.length - 1; index >= 0 && !isOld(index); index--) {
    const row = rows[index]!
    if (row.kind === "message" && row.message.author.id !== meId) count++
  }
  return count
}
