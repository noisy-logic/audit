import { callApi } from "../../lib/api.ts"
import { endSession } from "../../lib/sign-out.ts"
import { forgetPersonContent } from "../../lib/person-storage.ts"
import { discardUnsynced } from "../docs/unsynced-docs.ts"

/**
 * Stops push notifications to this browser: the next person to use it must not see the previous
 * one's messages in notifications. Signing out goes ahead when this fails.
 */
const leavePush = async () => {
  if (!("serviceWorker" in navigator)) return
  const registration = await navigator.serviceWorker.getRegistration().catch(() => undefined)
  const subscription = await registration?.pushManager.getSubscription().catch(() => null)
  if (subscription === null || subscription === undefined) return
  try {
    const endpoint = subscription.endpoint
    await callApi((api) => api.notifications.unsubscribePush({ payload: { endpoint } }))
  } catch {
    // The server drops the endpoint once the push service reports it gone.
  } finally {
    await subscription.unsubscribe().catch(() => false)
  }
}

/**
 * Ends the session and leaves nothing of the person in this browser: their push subscription,
 * chat drafts and unsaved doc edits go, then a full load of the sign-in page drops every copy of
 * their data held in memory (query cache, stores, open editors). Offline, the server's half waits:
 * the sign-in page says so and the session ends as soon as the server answers (`endSession`).
 * Callers warn first when `unsentWorkOf` or `unsyncedDocCount` finds work that would be lost.
 */
export async function signOut(userId: string): Promise<void> {
  await leavePush()
  forgetPersonContent(userId)
  discardUnsynced()
  await endSession(userId)
  window.location.assign("/login")
}
