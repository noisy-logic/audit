/**
 * Mail's web half. Each place loads its own code when it is first shown, and only that: the mail
 * page loads the reader when a message opens and the composer when one is written; a message's own
 * page, the accounts and the settings panel load none of the mail page. The entry holds only the
 * unread count beside the navigation entry and the palette's commands, which navigate. Notifications
 * carry their own page path (`/thread/<id>`, `/compose/<id>`), so they open without a route here.
 */
import { defineWeb, lazy, type WebContext, writable } from "@audit/component-sdk/web"

const mail = lazy(() => import("./web/mail-page.tsx"))

/**
 * Unread mail in every inbox, followed while something shows it. The places showing the badge (the
 * sidebar, the phone's bar, the palette) share one count: it is read when the first subscribes and
 * followed until the last leaves, not once for each.
 */
const unread = (context: WebContext) => {
  const count = writable(0)
  const refresh = () =>
    void context.api.json<{ count: number }>("GET", "/unread").then(
      (answer) => count.set(answer.count),
      // No account, or the server is away: the badge keeps its last count.
      () => {},
    )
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
        refresh()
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
