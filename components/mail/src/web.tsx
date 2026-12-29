/**
 * Mail's web half. Each place loads its own code when it is first shown, and only that: the mail
 * page loads the reader when a message opens and the composer when one is written; a message's own
 * page, the accounts and the settings panel load none of the mail page. The entry holds only the
 * unread count beside the navigation entry and the palette's commands, which navigate. Notifications
 * carry their own page path (`/thread/<id>`, `/compose/<id>`), so they open without a route here.
 */
import { defineWeb, lazy, type WebContext, writable } from "@audit/component-sdk/web"

const mail = lazy(() => import("./web/mail-page.tsx"))

/** How long the last count read stays good for a place that starts showing the badge again. */
const REREAD_AFTER_MS = 10_000

/**
 * Unread mail in every inbox, followed while something shows it. The places showing the badge (the
 * sidebar, the phone's bar, the palette) share one count: it is read when the first subscribes and
 * followed until the last leaves, not once for each. A place that shows it again within ten seconds of
 * the last read (a row mounted again) takes that count instead of asking again.
 */
const unread = (context: WebContext) => {
  const count = writable(0)
  let inFlight = false
  /** A change came while a read was on its way: one more read once it is back. */
  let again = false
  let readAt = Number.NEGATIVE_INFINITY
  const refresh = () => {
    if (inFlight) {
      again = true
      return
    }
    inFlight = true
    void context.api
      .json<{ count: number }>("GET", "/unread")
      .then(
        (answer) => {
          readAt = Date.now()
          count.set(answer.count)
        },
        // No account, or the server is away: the badge keeps its last count.
        () => {},
      )
      .finally(() => {
        inFlight = false
        if (!again) return
        again = false
        refresh()
      })
  }
  let watchers = 0
  let stopFollowing: ReadonlyArray<() => void> = []
  return {
    get: count.get,
    subscribe: (listener: () => void) => {
      const stop = count.subscribe(listener)
      watchers += 1
      if (watchers === 1) {
        stopFollowing = [
          context.onRealtime("mail.folders", refresh),
          context.onRealtime("mail.accounts", refresh),
        ]
        if (Date.now() - readAt > REREAD_AFTER_MS) refresh()
      }
      return () => {
        stop()
        watchers -= 1
        if (watchers === 0) for (const following of stopFollowing) following()
      }
    },
  }
}

export default defineWeb({
  pages: {
    "/": mail,
    "/thread/:threadId": mail,
    "/compose/:draftId": lazy(() => import("./web/compose-page.tsx")),
    "/accounts": lazy(() => import("./web/accounts-page.tsx")),
  },
  settings: { user: lazy(() => import("./web/settings.tsx")) },
  badges: { "/": unread },
  commands: {
    compose: (context) => context.navigate("/?compose=1"),
    "open-mail": (context) => context.navigate("/"),
  },
})
