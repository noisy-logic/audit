import type { Icon } from "@audit/kit/button"
import type { Notification } from "@audit/domain/notifications/schema"
import { localized } from "@audit/web-core/extensions/text"
import { i18n } from "@audit/web-core/i18n"
import { t } from "@lingui/core/macro"
import AtSign from "lucide-solid/icons/at-sign"
import Bell from "lucide-solid/icons/bell"
import CalendarClock from "lucide-solid/icons/calendar-clock"
import FileCheck from "lucide-solid/icons/file-check"
import KeyRound from "lucide-solid/icons/key-round"
import MessageCircle from "lucide-solid/icons/message-circle"
import MessageSquare from "lucide-solid/icons/message-square"
import Pencil from "lucide-solid/icons/pencil"
import Puzzle from "lucide-solid/icons/puzzle"
import Reply from "lucide-solid/icons/reply"
import TriangleAlert from "lucide-solid/icons/triangle-exclamation-point"
import UserCheck from "lucide-solid/icons/user-check"
import UserMinus from "lucide-solid/icons/user-minus"
import UserPlus from "lucide-solid/icons/user-plus"
import { createRoot } from "solid-js"
import { componentHost } from "../components/runtime.ts"
import { fromStore } from "../lib/reactive.ts"
import { navIcon } from "../shell/nav.ts"

/**
 * The installed components as a signal for the whole app: a row names a component's kind once
 * the component has loaded, also when the row was drawn before.
 */
const components = createRoot(() => fromStore(componentHost.states))

const CORE_KINDS: Readonly<Record<string, { readonly label: () => string; readonly icon: Icon }>> =
  {
    task_due_soon: { label: () => t`Task due soon`, icon: CalendarClock },
    task_overdue: { label: () => t`Task overdue`, icon: TriangleAlert },
    task_assigned: { label: () => t`Task assigned`, icon: UserPlus },
    task_unassigned: { label: () => t`Task unassigned`, icon: UserMinus },
    task_changed: { label: () => t`Task changed`, icon: Pencil },
    mention: { label: () => t`Mention`, icon: AtSign },
    comment_added: { label: () => t`New comment`, icon: MessageCircle },
    doc_review_due: { label: () => t`Doc review due`, icon: FileCheck },
    direct_message: { label: () => t`Direct message`, icon: MessageSquare },
    thread_reply: { label: () => t`Thread reply`, icon: Reply },
    invite_accepted: { label: () => t`Invite accepted`, icon: UserCheck },
    account_linked: { label: () => t`Sign-in linked`, icon: KeyRound },
    identity_linked: { label: () => t`Sign-in linked`, icon: KeyRound },
  }

/** The component a notification comes from: its own kind (`mail:new`), or one sent without. */
const componentOf = (notification: Notification): string | undefined => {
  const named = notification.payload["componentId"]
  if (notification.kind === "component") return typeof named === "string" ? named : undefined
  const colon = notification.kind.indexOf(":")
  if (colon > 0) return notification.kind.slice(0, colon)
  // A bare kind a bundled component kept from the feature it replaced (`event_reminder`).
  for (const state of components().values()) {
    if (state.status === "off") continue
    const kinds = state.component.contributes.notifications ?? []
    if (kinds.some((kind) => kind.kind === notification.kind)) return state.component.id
  }
  return undefined
}

/**
 * What kind of notification it is, as people read it: core's in the app's words; a component's
 * by the title its manifest gives the kind, else the component's name; "Notification" for a kind
 * nothing here knows.
 */
export const kindLabel = (notification: Notification): string => {
  const core = CORE_KINDS[notification.kind]
  if (core !== undefined) return core.label()
  const componentId = componentOf(notification)
  const state = componentId === undefined ? undefined : components().get(componentId)
  if (state === undefined || state.status === "off") return t`Notification`
  const own = state.component.contributes.notifications?.find(
    (kind) =>
      kind.kind === notification.kind || `${componentId}:${kind.kind}` === notification.kind,
  )
  return own === undefined ? state.component.name : localized(own.title, i18n.locale)
}

/** Core's own glyph for its kinds; a component's notification shows the component's mark. */
export const kindIcon = (notification: Notification): Icon => {
  const core = CORE_KINDS[notification.kind]
  if (core !== undefined) return core.icon
  const componentId = componentOf(notification)
  if (componentId === undefined) return Bell
  const state = components().get(componentId)
  const mark =
    state?.status === "off" ? undefined : state?.component.contributes.navigation?.[0]?.icon
  return mark === undefined ? Puzzle : navIcon(mark)
}

/** Whether a notification is one of core's kinds, whose glyph already says what it is. */
export const isCoreKind = (notification: Notification): boolean =>
  CORE_KINDS[notification.kind] !== undefined
