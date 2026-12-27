/**
 * Mail's web half. Each page loads its code when it is first opened; the entry holds only the
 * unread count beside the navigation entry and the palette's commands. Notifications carry their
 * own page path (`/thread/<id>`, `/compose/<id>`), so they open without a route here.
 */
import { defineWeb, lazy, type WebContext, writable } from "@audit/component-sdk/web"

const pages = () => import("./web/pages.tsx")

/** Unread mail in every inbox, followed while the sidebar shows it. */
const unread = (context: WebContext) => {
  const count = writable(0)
  const refresh = () =>
    void context.api.json<{ count: number }>("GET", "/unread").then(
      (answer) => count.set(answer.count),
      // No account, or the server is away: the badge keeps its last count.
      () => {},
    )
  return {
    get: count.get,
    subscribe: (listener: () => void) => {
      const stops = [
        count.subscribe(listener),
        context.onRealtime("mail.folders", refresh),
        context.onRealtime("mail.accounts", refresh),
      ]
      refresh()
      return () => {
        for (const stop of stops) stop()
      }
    },
  }
}

export default defineWeb({
  pages: {
    "/": lazy(() => pages().then((module) => module.mail)),
    "/thread/:threadId": lazy(() => pages().then((module) => module.mail)),
    "/compose/:draftId": lazy(() => pages().then((module) => module.compose)),
    "/accounts": lazy(() => pages().then((module) => module.accounts)),
  },
  settings: { user: lazy(() => pages().then((module) => module.settings)) },
  badges: { "/": unread },
  commands: {
    compose: (context) => context.navigate("/?compose=1"),
    "open-mail": (context) => context.navigate("/"),
  },
})
