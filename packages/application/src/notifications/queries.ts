/** Reads of the caller's own inbox and settings. */
import type { NotificationSettings } from "@audit/domain/notifications/schema"
import { Effect } from "effect"
import { currentUser } from "../current-user.ts"
import { Mailer } from "./mail.ts"
import { NotificationReads } from "./ports.ts"
import { PushTransport } from "./push.ts"
import { withLinkTitles } from "./links.ts"
import { withTaskRefs } from "./refs.ts"

/**
 * Newest first; `archived` selects the archive instead of the open inbox. A task's payload gets its
 * current `ref` when the caller may see its project.
 */
export const myNotifications = (archived: boolean) =>
  Effect.gen(function* () {
    const reads = yield* NotificationReads
    const userId = yield* currentUser("notification.read")
    const listed = yield* reads.listNotifications(userId, archived)
    const payloads = yield* withTaskRefs(
      yield* withLinkTitles(
        userId,
        listed.map((notification) => notification.payload),
      ),
    )
    return listed.map((notification, at) => ({ ...notification, payload: payloads[at]! }))
  })

/** How many of the caller's open notifications are unread: the Inbox badge. */
export const myUnreadNotificationCount = () =>
  Effect.gen(function* () {
    const reads = yield* NotificationReads
    const userId = yield* currentUser("notification.read")
    return { unread: yield* reads.countUnreadNotifications(userId) }
  })

/** Preferences, quiet hours and push/email availability for the caller. */
export const notificationSettings = () =>
  Effect.gen(function* () {
    const reads = yield* NotificationReads
    const userId = yield* currentUser("notification.settings")
    const push = yield* PushTransport
    const mailer = yield* Mailer
    const prefs = yield* reads.listPrefs(userId)
    const profile = yield* reads.findQuietHours(userId)
    const pushSubscribed = yield* reads.hasPushSubscription(userId)
    const settings: NotificationSettings = {
      prefs,
      quietStart: profile?.quietStart ?? null,
      quietEnd: profile?.quietEnd ?? null,
      timezone: profile?.timezone ?? "UTC",
      pushPublicKey: yield* push.publicKey,
      pushSubscribed,
      emailEnabled: mailer.enabled,
    }
    return settings
  })
