/**
 * Signing out, including while the server cannot be reached. Kept apart from `auth.ts` (the Better
 * Auth client) so the session check every page runs does not load it.
 */

/** The person whose sign-out this browser has not got the server to confirm yet. */
const PENDING_SIGN_OUT_KEY = "audit.signOutPending"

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
 * browser as signed out until then. Returns whether the server ended it.
 */
export const endSession = async (userId: string): Promise<boolean> => {
  try {
    localStorage.setItem(PENDING_SIGN_OUT_KEY, userId)
  } catch {
    // Without storage the sign-out can only finish now.
  }
  try {
    // Better Auth's sign-out endpoint, as its client calls it; 401: the session had already ended.
    const response = await fetch("/api/auth/sign-out", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
      credentials: "same-origin",
    })
    if (!response.ok && response.status !== 401) return false
  } catch {
    return false
  }
  clearPendingSignOut()
  return true
}
