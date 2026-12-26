import { useLingui } from "@lingui/react/macro"
import { Link, useRouterState } from "@tanstack/react-router"
import type { Me } from "@audit/domain/identity/schema"
import { isWorkspaceAdmin } from "@audit/domain/roles"
import { useSidebar } from "@audit/ui/sidebar.tsx"
import { MoreHorizontal } from "lucide-react"
import { lazy, Suspense, useState } from "react"
import { useChatUnreadTotal } from "../chat/chat-nav.tsx"
import { useInboxUnreadCount } from "../inbox/nav-link.tsx"
import { entryPath, isEntryActive, navEntriesFor, type NavBadge } from "@audit/web-core/navigation"
import { NavIcon, useNavigationEntries } from "./navigation.tsx"

// The drawer and its gesture code load on the first tap, so wide screens never download them.
const MoreDrawer = lazy(() => import("./more-drawer.tsx"))

const TAB_CLASS =
  "flex min-h-11 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-md px-1 text-fg-muted outline-none focus-visible:ring-2 focus-visible:ring-focus aria-[current=page]:text-fg aria-expanded:text-fg"

/**
 * Fixed bottom navigation below 768 px: the registry's phone tabs, then More, which opens the
 * sidebar views in a full-height drawer.
 */
export function MobileTabBar({ me }: { readonly me: Me }) {
  const { t } = useLingui()
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const { openMobile, setOpenMobile } = useSidebar()
  const counts: Readonly<Record<NavBadge, number>> = {
    inbox: useInboxUnreadCount(),
    chat: useChatUnreadTotal(),
  }
  // Kept mounted after the first open so the drawer can animate closed.
  const [moreUsed, setMoreUsed] = useState(false)
  const tabs = navEntriesFor(useNavigationEntries(), "phone-tab", {
    admin: isWorkspaceAdmin(me.role),
    manager: false,
  })

  return (
    <nav
      aria-label={t`Primary`}
      className="fixed inset-x-0 bottom-0 z-40 flex border-t border-hairline bg-surface/95 px-1 pt-1 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
    >
      {tabs.map((tab) => {
        const label = (tab.tabLabel ?? tab.label)()
        const count = tab.badge === undefined ? 0 : counts[tab.badge]
        return (
          <Link
            key={tab.id}
            to={entryPath(tab, undefined)}
            className={TAB_CLASS}
            activeOptions={{ exact: tab.exact === true }}
            aria-current={isEntryActive(tab, pathname, undefined) ? "page" : undefined}
          >
            <span className="relative">
              <NavIcon name={tab.icon} className="size-5" />
              {count > 0 && (
                <span
                  aria-hidden="true"
                  className="absolute -end-4 -top-2 min-w-4 rounded-full bg-accent px-1 text-center text-[10px] leading-4 text-accent-fg"
                >
                  {count > 9 ? "9+" : count}
                </span>
              )}
            </span>
            <span className="max-w-full truncate text-[11px]">{label}</span>
            {count > 0 && <span className="sr-only">{t`${count} unread`}</span>}
          </Link>
        )
      })}
      <button
        type="button"
        className={TAB_CLASS}
        aria-haspopup="dialog"
        aria-expanded={openMobile}
        onClick={() => {
          setMoreUsed(true)
          setOpenMobile(true)
        }}
      >
        <MoreHorizontal aria-hidden="true" className="size-5" />
        <span className="max-w-full truncate text-[11px]">{t`More`}</span>
      </button>
      {moreUsed && (
        <Suspense fallback={null}>
          <MoreDrawer me={me} open={openMobile} onOpenChange={setOpenMobile} />
        </Suspense>
      )}
    </nav>
  )
}
