import { useLingui } from "@lingui/react/macro"
import {
  AtSign,
  Bell,
  CalendarClock,
  CalendarDays,
  CalendarPlus,
  FileCheck,
  MessageCircle,
  MessageSquare,
  Pencil,
  Reply,
  Sparkles,
  TriangleAlert,
  UserCheck,
  UserMinus,
  UserPlus,
  type LucideIcon,
} from "lucide-react"

/** Notification kinds the server emits; `Notification.kind` is a plain string on the wire. */
export const NOTIFICATION_KINDS = [
  "task_due_soon",
  "task_overdue",
  "task_assigned",
  "task_unassigned",
  "task_changed",
  "mention",
  "comment_added",
  "doc_review_due",
  "direct_message",
  "thread_reply",
  "invite_accepted",
  "event_invited",
  "event_changed",
  "event_reminder",
] as const

export type NotificationKind = (typeof NOTIFICATION_KINDS)[number]

const isKind = (kind: string): kind is NotificationKind =>
  (NOTIFICATION_KINDS as ReadonlyArray<string>).includes(kind)

const ICONS: Record<NotificationKind, LucideIcon> = {
  task_due_soon: CalendarClock,
  task_overdue: TriangleAlert,
  task_assigned: UserPlus,
  task_unassigned: UserMinus,
  task_changed: Pencil,
  mention: AtSign,
  comment_added: MessageCircle,
  doc_review_due: FileCheck,
  direct_message: MessageSquare,
  thread_reply: Reply,
  invite_accepted: UserCheck,
  event_invited: CalendarPlus,
  event_changed: CalendarDays,
  event_reminder: Bell,
}

/** Translated kind name. Unknown kinds from a newer server fall back to a generic label. */
export const useKindText = (): ((kind: string) => string) => {
  const { t } = useLingui()
  const labels: Record<NotificationKind, string> = {
    task_due_soon: t`Task due soon`,
    task_overdue: t`Task overdue`,
    task_assigned: t`Task assigned`,
    task_unassigned: t`Task unassigned`,
    task_changed: t`Task changed`,
    mention: t`Mention`,
    comment_added: t`New comment`,
    doc_review_due: t`Doc review due`,
    direct_message: t`Direct message`,
    thread_reply: t`Thread reply`,
    invite_accepted: t`Invite accepted`,
    event_invited: t`Event invitation`,
    event_changed: t`Event changed`,
    event_reminder: t`Event reminder`,
  }
  const fallback = t`Notification`
  const proposal = t`AI proposal`
  return (kind) => (isKind(kind) ? labels[kind] : kind === "ai_proposal" ? proposal : fallback)
}

/**
 * What happened, as the rest of a sentence that starts with the actor ("mentioned you"). Kinds
 * without an actor (reminders, due dates) read on their own ("Due soon").
 */
export const useActionText = (): ((kind: string) => string) => {
  const { t } = useLingui()
  const phrases: Record<NotificationKind, string> = {
    task_due_soon: t`Due soon`,
    task_overdue: t`Overdue`,
    task_assigned: t`assigned you`,
    task_unassigned: t`unassigned you from`,
    task_changed: t`changed`,
    mention: t`mentioned you`,
    comment_added: t`commented on`,
    doc_review_due: t`Review due`,
    direct_message: t`sent you a message`,
    thread_reply: t`replied in a thread`,
    invite_accepted: t`joined the workspace`,
    event_invited: t`invited you to`,
    event_changed: t`changed the event`,
    event_reminder: t`Starting soon`,
  }
  const proposal = t`An AI proposal is waiting for your review`
  const fallback = t`New activity`
  return (kind) => (isKind(kind) ? phrases[kind] : kind === "ai_proposal" ? proposal : fallback)
}

/** Decorative: the kind's text label sits next to it. */
export function KindIcon({
  kind,
  className = "size-4 shrink-0 text-fg-muted",
}: {
  readonly kind: string
  readonly className?: string
}) {
  const Icon = isKind(kind) ? ICONS[kind] : kind === "ai_proposal" ? Sparkles : Bell
  return <Icon aria-hidden="true" className={className} />
}
