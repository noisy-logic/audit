import { Schema } from "effect"
import { COMPONENT_ENTITY_TYPE } from "../entity.ts"
import { EntityId, NotificationId, UserId } from "../ids.ts"

/** The core's notification kinds, seeded in the `notification_kinds` registry. */
export const CoreNotificationKind = Schema.Literals([
  "task_due_soon",
  "task_overdue",
  "task_assigned",
  "mention",
  "doc_review_due",
  "direct_message",
  "thread_reply",
  "task_unassigned",
  "task_changed",
  "comment_added",
  "invite_accepted",
  /** Someone's account was linked to a sign-in by its verified email. */
  "account_linked",
  /** A sign-in was linked to someone's account by hand, or such a link was confirmed. */
  "identity_linked",
  /** Sent by a component without a kind of its own; it names a page, never an entity. */
  "component",
])
export type CoreNotificationKind = typeof CoreNotificationKind.Type

/**
 * A kind a component registered, `<component id>:<kind>` (named like a component's entity types).
 * It may name an entity, which its recipient must be able to read, or only a page.
 */
export const ComponentNotificationKind = Schema.TemplateLiteral([
  Schema.String,
  ":",
  Schema.String,
]).check(Schema.isPattern(COMPONENT_ENTITY_TYPE))
export type ComponentNotificationKind = typeof ComponentNotificationKind.Type

const isCoreNotificationKind = Schema.is(CoreNotificationKind)

/**
 * A kind a bundled component keeps from the built-in feature it replaced (`event_reminder`): a
 * bare name that is not one of core's, owned by the component in `notification_kinds`.
 */
export const BareNotificationKind: Schema.Codec<string & {}> = Schema.String.check(
  Schema.makeFilter<string>((kind) =>
    /^[a-z][a-z0-9_]{0,39}$/.test(kind) && !isCoreNotificationKind(kind)
      ? undefined
      : "must be a lowercase name that is not one of core's notification kinds",
  ),
)

/**
 * A core kind or a component's. The shape alone does not make a component kind real: it must be
 * registered (`notification_kinds`) and its component enabled, which only the store can tell.
 */
export const NotificationKind = Schema.Union([
  CoreNotificationKind,
  ComponentNotificationKind,
  BareNotificationKind,
])
export type NotificationKind = typeof NotificationKind.Type

export const NotificationChannel = Schema.Literals(["in_app", "push", "email"])
export type NotificationChannel = typeof NotificationChannel.Type

export const Notification = Schema.Struct({
  id: NotificationId,
  kind: NotificationKind,
  /**
   * `null` for `component` notifications, which point at a component page instead, and for a
   * component kind's that name no entity.
   */
  entityId: Schema.NullOr(EntityId),
  actorId: Schema.NullOr(UserId),
  /**
   * What the notification is about. A task's holds its `projectId`, `number` and `title`; the read
   * adds `ref` (`engineering#34`, by the project's current name) when the reader may see the project.
   */
  payload: Schema.Record(Schema.String, Schema.Unknown),
  groupKey: Schema.String,
  readAt: Schema.NullOr(Schema.Date),
  archivedAt: Schema.NullOr(Schema.Date),
  createdAt: Schema.Date,
})
export type Notification = typeof Notification.Type

export const NotificationPref = Schema.Struct({
  kind: Schema.String,
  channel: NotificationChannel,
  enabled: Schema.Boolean,
})
export type NotificationPref = typeof NotificationPref.Type

/** The caller's delivery settings. `prefs` lists explicit overrides; absent pairs use the defaults. */
export const NotificationSettings = Schema.Struct({
  prefs: Schema.Array(NotificationPref),
  quietStart: Schema.NullOr(Schema.String),
  quietEnd: Schema.NullOr(Schema.String),
  timezone: Schema.String,
  pushPublicKey: Schema.NullOr(Schema.String),
  pushSubscribed: Schema.Boolean,
  emailEnabled: Schema.Boolean,
})
export type NotificationSettings = typeof NotificationSettings.Type

export const UpdateNotificationPrefInput = NotificationPref
export type UpdateNotificationPrefInput = typeof UpdateNotificationPrefInput.Type

const QuietTime = Schema.NullOr(
  Schema.String.check(Schema.isPattern(/^([01][0-9]|2[0-3]):[0-5][0-9]$/)),
)

export const UpdateQuietHoursInput = Schema.Struct({
  quietStart: QuietTime,
  quietEnd: QuietTime,
})
export type UpdateQuietHoursInput = typeof UpdateQuietHoursInput.Type

/**
 * A push endpoint is an https URL with a host and no credentials. Whether the host is a public
 * address is checked in core, where DNS is available.
 */
export const isPushEndpoint = (value: string): boolean => {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  return (
    url.protocol === "https:" && url.username === "" && url.password === "" && url.hostname !== ""
  )
}

export const PushSubscriptionInput = Schema.Struct({
  endpoint: Schema.String.check(
    Schema.isMaxLength(2048),
    Schema.makeFilter<string>((value) => isPushEndpoint(value)),
  ),
  p256dh: Schema.String.check(Schema.isMaxLength(256)),
  auth: Schema.String.check(Schema.isMaxLength(256)),
})
export type PushSubscriptionInput = typeof PushSubscriptionInput.Type

export const RemovePushSubscriptionInput = Schema.Struct({
  endpoint: Schema.String.check(Schema.isMaxLength(2048)),
})
export type RemovePushSubscriptionInput = typeof RemovePushSubscriptionInput.Type
