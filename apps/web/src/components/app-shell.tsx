import { Trans } from "@lingui/react/macro"
import { TooltipProvider } from "@audit/ui/tooltip.tsx"
import type { Me } from "@audit/domain/identity/schema"
import { readSidebarWidth, SidebarInset, SidebarProvider } from "@audit/ui/sidebar.tsx"
import { useMatches } from "@tanstack/react-router"
import { lazy, Suspense, type ReactNode } from "react"
import { AssistantDock, AssistantPanel } from "./ai/assistant-panel.tsx"
import { AppHeader } from "./shell/app-header.tsx"
import { AppSidebar } from "./shell/app-sidebar.tsx"
import { ConnectionNotice } from "./shell/connection-notice.tsx"
import { LiveAnnouncer, RouteTitle } from "./shell/live-announcer.tsx"
import { MobileTabBar } from "./shell/mobile-tab-bar.tsx"
import { useSidebarDefault } from "./shell/sidebar-context.ts"
import { CommandPalette } from "./palette/command-palette.tsx"
import { ShortcutsHelp } from "./shortcuts-help.tsx"
import { useNavigationShortcuts } from "./shortcuts-keys.ts"
import { QuickSwitcher } from "./docs/quick-switcher.tsx"
import { DailyNoteShortcut } from "./docs/daily-note.tsx"
import { useDocFocus } from "./docs/workspace-hooks.ts"

// Installed components: loaded after the shell, so the shell stays inside its budget.
const ComponentBridge = lazy(() => import("./extensions/bridge.tsx"))

const MAIN_CLASS =
  "flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-recessed pb-[calc(4rem+env(safe-area-inset-bottom))] scroll-pb-[calc(4rem+env(safe-area-inset-bottom))] outline-none md:scroll-pb-0"

/**
 * Signed-in frame: the sidebar with its sliding views, the 48 px top bar, `main` (the scroll
 * container, on the recessed canvas) and, below 768 px, the bottom tab bar. Routes with
 * `staticData.fullBleed` get `main` without padding; focus mode (Ctrl+. in a doc) hides the
 * sidebar and the top bar.
 */
export function AppShell({ me, children }: { readonly me: Me; readonly children: ReactNode }) {
  useNavigationShortcuts()
  const fullBleed = useMatches({
    select: (matches) => matches.some((match) => match.staticData.fullBleed === true),
  })
  const focused = useDocFocus()
  const sidebar = useSidebarDefault(me.userId)
  return (
    <TooltipProvider>
      <SidebarProvider
        defaultOpen={sidebar.defaultOpen}
        context={sidebar.context}
        defaultWidth={readSidebarWidth()}
      >
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:fixed focus:start-2 focus:top-2 focus:z-50 focus:rounded-md focus:bg-surface focus:px-3 focus:py-2 focus:text-sm focus:shadow-md focus:ring-2 focus:ring-focus"
        >
          <Trans>Skip to content</Trans>
        </a>
        {!focused && <AppSidebar me={me} />}
        <SidebarInset className="h-svh max-h-svh min-h-0 overflow-hidden">
          {!focused && <AppHeader />}
          {/* From 1024 px the assistant docks beside `main`; below that it is a sheet. */}
          <div className="flex min-h-0 min-w-0 flex-1">
            <main
              id="main"
              data-scroll-restoration-id="main"
              data-full-bleed={fullBleed ? "" : undefined}
              tabIndex={-1}
              className={
                fullBleed
                  ? `${MAIN_CLASS} md:pb-0`
                  : `${MAIN_CLASS} px-4 pt-4 md:px-8 md:pt-6 md:pb-8`
              }
            >
              {children}
            </main>
            {!focused && <AssistantDock />}
          </div>
          <MobileTabBar me={me} />
        </SidebarInset>
        <AssistantPanel />
        <CommandPalette me={me} />
        <QuickSwitcher />
        <DailyNoteShortcut />
        <ShortcutsHelp />
        <LiveAnnouncer />
        <ConnectionNotice />
        <RouteTitle workspace={me.workspace.name} />
        <Suspense>
          <ComponentBridge me={me} />
        </Suspense>
      </SidebarProvider>
    </TooltipProvider>
  )
}
