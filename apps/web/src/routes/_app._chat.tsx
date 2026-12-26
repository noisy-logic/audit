import { useEffect, useRef, useState, type ComponentProps } from "react"
import { createFileRoute, Outlet, useRouterState } from "@tanstack/react-router"
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@audit/ui/resizable.tsx"
import { ChatNav } from "../components/chat/chat-nav.tsx"
import { ChatListRail } from "../components/chat/chat-list-rail.tsx"
import { ChatPresenceProvider } from "../components/chat/chat-presence.tsx"
import { readPanelLayout, writePanelLayout } from "../components/chat/panel-layout.ts"
import { useKeyboardInset } from "../components/chat/use-keyboard-inset.ts"
import { useMediaQuery, useWideScreen } from "../components/chat/use-wide-screen.ts"

const LIST_LAYOUT_KEY = "audit.chatPanel"

type PanelRef = Extract<ComponentProps<typeof ResizablePanel>["panelRef"], { current: unknown }>
type PanelHandle = PanelRef["current"]

export const Route = createFileRoute("/_app/_chat")({
  staticData: { fullBleed: true },
  component: ChatLayout,
})

/**
 * Chat fills the content area with up to three panes: the channel list, the conversation and a
 * thread or details pane (laid out by the channel route). From `md` up the list sits beside the
 * conversation and folds into a rail while a side pane is open below `xl`. Below `md` one pane
 * shows at a time: the list at `/chat`, then the conversation, then its thread or details, each
 * with a Back button in its header.
 */
function ChatLayout() {
  const { me } = Route.useRouteContext()
  const wide = useWideScreen()
  const xl = useMediaQuery("(min-width: 1280px)")
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const panePicked = useRouterState({
    select: (state) => {
      const search: object = state.location.search
      return "pane" in search && typeof search.pane === "string"
    },
  })
  const onList = pathname.replace(/\/$/, "") === "/chat"
  const sideOpen =
    /^\/c\/[^/]+\/t\//.test(pathname) || (/^\/c\/[^/]+\/?$/.test(pathname) && panePicked)
  const collapseList = wide && sideOpen && !xl
  const listRef = useRef<PanelHandle>(null)
  const [listCollapsed, setListCollapsed] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const keyboard = useKeyboardInset(root)

  useEffect(() => {
    if (collapseList) listRef.current?.collapse()
    else listRef.current?.expand()
  }, [collapseList])

  return (
    <ChatPresenceProvider>
      <div
        ref={root}
        className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface"
        style={keyboard === 0 ? undefined : { paddingBottom: keyboard }}
      >
        {wide ? (
          <ResizablePanelGroup
            id="chat-panels"
            orientation="horizontal"
            className="min-h-0 flex-1"
            defaultLayout={readPanelLayout(LIST_LAYOUT_KEY)}
            onLayoutChanged={(layout) => {
              // The fold for a side pane is not a choice the person made, so it is not kept.
              if (!listCollapsed) writePanelLayout(LIST_LAYOUT_KEY, layout)
            }}
          >
            <ResizablePanel
              id="chat-list"
              panelRef={listRef}
              defaultSize="22%"
              minSize="200px"
              maxSize="35%"
              collapsible
              collapsedSize="48px"
              onResize={() => setListCollapsed(listRef.current?.isCollapsed() ?? false)}
              className="min-w-0 bg-elevated"
            >
              {listCollapsed ? <ChatListRail meId={me.userId} /> : <ChatNav meId={me.userId} />}
            </ResizablePanel>
            <ResizableHandle />
            <ResizablePanel id="chat-content" minSize="40%" className="flex min-w-0 flex-col">
              <Outlet />
            </ResizablePanel>
          </ResizablePanelGroup>
        ) : onList ? (
          <ChatNav meId={me.userId} standalone />
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">
            <Outlet />
          </div>
        )}
      </div>
    </ChatPresenceProvider>
  )
}
