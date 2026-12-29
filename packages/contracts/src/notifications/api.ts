import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api"
import { CommandErrors } from "../errors.ts"
import { Authentication } from "../http.ts"
import { ChannelId, NotificationId } from "@audit/domain/ids"
import {
  Notification,
  NotificationSettings,
  PushSubscriptionInput,
  RemovePushSubscriptionInput,
  UpdateNotificationPrefInput,
  UpdateQuietHoursInput,
} from "@audit/domain/notifications/schema"

/** The caller's inbox and delivery settings. Every route is scoped to the caller. */
export const NotificationsApi = HttpApiGroup.make("notifications")
  .add(
    HttpApiEndpoint.get("list", "/api/notifications", {
      query: { archived: Schema.optional(Schema.Literals(["true", "false"])) },
      success: Schema.Array(Notification),
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.get("unreadCount", "/api/notifications/unread-count", {
      success: Schema.Struct({ unread: Schema.Int }),
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("readAll", "/api/notifications/read-all", {
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("read", "/api/notifications/:notificationId/read", {
      params: { notificationId: NotificationId },
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("unread", "/api/notifications/:notificationId/unread", {
      params: { notificationId: NotificationId },
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("archive", "/api/notifications/:notificationId/archive", {
      params: { notificationId: NotificationId },
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("unarchive", "/api/notifications/:notificationId/unarchive", {
      params: { notificationId: NotificationId },
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.get("settings", "/api/notifications/settings", {
      success: NotificationSettings,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.put("updatePref", "/api/notifications/prefs", {
      payload: UpdateNotificationPrefInput,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.put("updateQuietHours", "/api/notifications/quiet-hours", {
      payload: UpdateQuietHoursInput,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("subscribePush", "/api/notifications/push", {
      payload: PushSubscriptionInput,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("unsubscribePush", "/api/notifications/push/remove", {
      payload: RemovePushSubscriptionInput,
      error: CommandErrors,
    }),
  )
  .middleware(Authentication)

/**
 * The messages unread in chat, beside the Chat entry on every page, and the channels that count
 * them, whose changes ask for the count again. Here beside the inbox's count rather than in chat's
 * group: every page loads this file already, and chat's whole contract would be one more.
 */
export const ChatUnreadApi = HttpApiGroup.make("chatUnread")
  .add(
    HttpApiEndpoint.get("count", "/api/chat/unread-count", {
      success: Schema.Struct({ unread: Schema.Int, channels: Schema.Array(ChannelId) }),
      error: CommandErrors,
    }),
  )
  .middleware(Authentication)
