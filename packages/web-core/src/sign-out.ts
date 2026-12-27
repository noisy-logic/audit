/**
 * Signing out, including while the server cannot be reached. Kept apart from `auth.ts` (the Better
 * Auth client) so the session check every page runs does not load it.
 */
import { sendRequest } from "./writes.ts"

/** The person whose sign-out this browser has not got the server to confirm yet. */
export const PENDING_SIGN_OUT_KEY = "audit.signOutPending"

/** Who signed out on this browser while the server could not be reached, if anyone. */
export const pendingSignOut = (): string | null => {
  try {
    return localStorage.getItem(PENDING_SIGN_OUT_KEY)
  } catch {
    return null
  }
}

/** Forgets a pending sign-out: the server ended that session, or someone else signed in. */
export const clearPendingSignOut = (): void => {
  try {
    localStorage.removeItem(PENDING_SIGN_OUT_KEY)
  } catch {
    // Without storage nothing was pending.
  }
}

/**
 * Ends `userId`'s session on the server. Until the server confirms, the sign-out stays pending in
 * this browser: `sessionQuery` ends the session as soon as the server answers and treats the
 * browser as signed out until then. Returns `false` when the server did not end it, else where the
 * browser goes next to sign out at the provider too (`null`: nowhere).
 */
export const endSession = async (
  userId: string,
): Promise<false | { readonly location: string | null }> => {
  try {
    localStorage.setItem(PENDING_SIGN_OUT_KEY, userId)
  } catch {
    // Without storage the sign-out can only finish now.
  }
  try {
    // 401: the session had already ended.
    const response = await sendRequest(globalThis.fetch, "/api/auth/sign-out", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
      credentials: "same-origin",
    })
    if (!response.ok && response.status !== 401) return false
    const answer: unknown = response.ok ? await response.json().catch(() => null) : null
    const location =
      typeof answer === "object" &&
      answer !== null &&
      "location" in answer &&
      typeof answer.location === "string"
        ? answer.location
        : null
    clearPendingSignOut()
    return { location }
  } catch {
    return false
  }
}
