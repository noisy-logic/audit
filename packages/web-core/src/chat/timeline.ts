import type { Message } from "@audit/domain/chat/schema"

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
  readonly locale: string
}

/** Calendar-day label: Today, Yesterday, or the localized full date. */
const dayLabel = (date: Date, now: Date, labels: DayLabels): string => {
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (date.toDateString() === now.toDateString()) return labels.today
  if (date.toDateString() === yesterday.toDateString()) return labels.yesterday
  return new Intl.DateTimeFormat(labels.locale, { dateStyle: "full" }).format(date)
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
  const now = new Date()
  let previousDay: string | null = null
  let previous: Message | undefined
  messages.forEach((message, position) => {
    let breaks = false
    if (position === dividerAt) {
      rows.push({ kind: "divider" })
      breaks = true
    }
    const date = new Date(message.createdAt)
    const day = date.toDateString()
    if (day !== previousDay) {
      rows.push({ kind: "day", day, label: dayLabel(date, now, labels) })
      previousDay = day
      breaks = true
    }
    const compact = !breaks && continuesGroup(previous, message)
    rows.push({ kind: "message", message, compact })
    previous = message
  })
  return rows
}
