import { endSession } from "./sign-out.ts"
import { forgetPersonContent } from "./person-storage.ts"
import { discardUnsynced } from "./docs/unsynced-docs.ts"
import { leavePush } from "./push.ts"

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
  const ended = await endSession(userId)
  // The provider's own sign-out page, when it has one, sends the browser back to sign-in.
  window.location.assign(ended === false || ended.location === null ? "/sign-in" : ended.location)
}
