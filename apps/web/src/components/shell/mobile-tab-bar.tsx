import { useLingui } from "@lingui/react/macro"
import { Link, useRouterState } from "@tanstack/react-router"
import { isWorkspaceAdmin } from "@audit/domain/roles"
import type { Me } from "@audit/domain/identity/schema"
import {
  FolderKanban,
  Home,
  Inbox,
  MessagesSquare,
  MoreHorizontal,
  type LucideIcon,
} from "lucide-react"
import { lazy, Suspense, useState } from "react"
import { useChatUnreadTotal } from "../chat/chat-nav.tsx"
import { useInboxUnreadCount } from "../inbox/nav-link.tsx"
import { isPathActive } from "./path.ts"

type Icon = LucideIcon

// The drawer and its gesture code load on the first tap, so wide screens never download them.
const MoreDrawer = lazy(() => import("./more-drawer.tsx"))

const TAB_CLASS =
  "flex min-h-11 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-md px-1 text-fg-muted outline-none focus-visible:ring-2 focus-visible:ring-focus aria-[current=page]:text-fg"

/** Fixed bottom navigation below `md`. Items past the first four live in the "More" drawer. */
export function MobileTabBar({ me }: { readonly me: Me }) {
  const { t } = useLingui()
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const inboxUnread = useInboxUnreadCount()
  const chatUnread = useChatUnreadTotal()
  const [moreOpen, setMoreOpen] = useState(false)
  // Kept mounted after the first open so the drawer can animate closed.
  const [moreUsed, setMoreUsed] = useState(false)
  const admin = isWorkspaceAdmin(me.role)

  const tabs: ReadonlyArray<{
    to: string
    label: string
    icon: Icon
    badge: number
    exact?: boolean
  }> = [
    { to: "/", label: t`Home`, icon: Home, badge: 0, exact: true },
    { to: "/inbox", label: t`Inbox`, icon: Inbox, badge: inboxUnread },
    { to: "/chat", label: t`Chat`, icon: MessagesSquare, badge: chatUnread },
    { to: "/projects", label: t`Projects`, icon: FolderKanban, badge: 0 },
  ]

  return (
    <nav
      aria-label={t`Primary`}
      className="fixed inset-x-0 bottom-0 z-40 flex border-t bg-surface/95 px-1 pt-1 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
    >
      {tabs.map((tab) => {
        const active = isPathActive(pathname, tab.to)
        return (
          <Link
            key={tab.to}
            to={tab.to}
            activeOptions={{ exact: tab.exact === true }}
            className={TAB_CLASS}
            aria-current={active ? "page" : undefined}
            title={tab.label}
          >
            <span className="relative">
              <tab.icon aria-hidden="true" className="size-5" />
              {tab.badge > 0 && (
                <span className="absolute -end-4 -top-2 min-w-4 rounded-full bg-accent px-1 text-center text-[10px] leading-4 text-accent-fg">
                  {tab.badge > 9 ? "9+" : tab.badge}
                </span>
              )}
            </span>
            <span className="max-w-full truncate text-[11px]">{tab.label}</span>
          </Link>
        )
      })}
      <button
        type="button"
        className={TAB_CLASS}
        aria-haspopup="dialog"
        aria-expanded={moreOpen}
        onClick={() => {
          setMoreUsed(true)
          setMoreOpen(true)
        }}
      >
        <MoreHorizontal aria-hidden="true" className="size-5" />
        <span className="max-w-full truncate text-[11px]">{t`More`}</span>
      </button>
      {moreUsed && (
        <Suspense fallback={null}>
          <MoreDrawer me={me} admin={admin} open={moreOpen} onOpenChange={setMoreOpen} />
        </Suspense>
      )}
    </nav>
  )
}
