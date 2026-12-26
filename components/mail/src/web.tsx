/**
 * Mail's pages. Each loads when it is first opened (its own chunk); the entry holds only the
 * unread count of the navigation badge.
 */
import { defineWeb } from "@audit/component-sdk/web"
import { lazy } from "react"
import { unreadCount } from "./web/api.ts"

const MailPage = lazy(() => import("./web/pages/mail.tsx").then((m) => ({ default: m.MailPage })))
const ThreadPage = lazy(() =>
  import("./web/pages/mail.tsx").then((m) => ({ default: m.ThreadPage })),
)
const ComposePage = lazy(() =>
  import("./web/pages/compose.tsx").then((m) => ({ default: m.ComposePage })),
)
const AccountsPage = lazy(() =>
  import("./web/pages/accounts.tsx").then((m) => ({ default: m.AccountsPage })),
)

export default defineWeb({
  pages: {
    "/": MailPage,
    "/thread/:threadId": ThreadPage,
    "/compose/:draftId": ComposePage,
    "/accounts": AccountsPage,
  },
  badge: { topic: "mail.folders", count: unreadCount },
})
