import { useEffect } from "react"
import { createFileRoute, Outlet, useMatchRoute } from "@tanstack/react-router"
import type { ChannelId } from "@audit/domain/ids"
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@audit/ui/resizable.tsx"
import {
  ChannelDetails,
  DETAILS_TABS,
  type DetailsTab,
} from "../components/chat/channel-details.tsx"
import { ChannelView } from "../components/chat/channel-view.tsx"
import { writeLastChannel } from "../components/chat/chat-model.ts"
import { readPanelLayout, writePanelLayout } from "../components/chat/panel-layout.ts"
import { useWideScreen } from "../components/chat/use-wide-screen.ts"

const SIDE_LAYOUT_KEY = "audit.chatSidePanel"

interface ChannelSearch {
  /** The details pane and its tab; absent when the pane is closed. */
  readonly pane?: DetailsTab
}

export const Route = createFileRoute("/_app/_chat/c/$channelId")({
  validateSearch: (raw: Record<string, unknown>): ChannelSearch => {
    const pane = DETAILS_TABS.find((tab) => tab === raw.pane)
    return pane === undefined ? {} : { pane }
  },
  component: ChannelRoute,
})

/**
 * A conversation and, beside it, its thread (the child route) or its details (`?pane=`). From
 * `md` up the side pane is resizable and its width is kept; below `md` it replaces the
 * conversation, and its header leads back.
 */
function ChannelRoute() {
  const { channelId } = Route.useParams()
  const { pane } = Route.useSearch()
  const { me } = Route.useRouteContext()
  const wide = useWideScreen()
  const matchRoute = useMatchRoute()
  const inThread = matchRoute({ to: "/c/$channelId/t/$threadId", fuzzy: true }) !== false
  const id = channelId as ChannelId

  useEffect(() => {
    writeLastChannel(channelId)
  }, [channelId])

  const side = inThread ? (
    <Outlet />
  ) : pane === undefined ? null : (
    <ChannelDetails channelId={id} meId={me.userId} tab={pane} />
  )

  if (!wide) {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {side ?? <ChannelView channelId={id} meId={me.userId} />}
      </div>
    )
  }

  return (
    <ResizablePanelGroup
      id="chat-side-panels"
      orientation="horizontal"
      className="min-h-0 flex-1"
      defaultLayout={readPanelLayout(SIDE_LAYOUT_KEY)}
      onLayoutChanged={(layout) => {
        if (side !== null) writePanelLayout(SIDE_LAYOUT_KEY, layout)
      }}
    >
      <ResizablePanel id="chat-conversation" minSize="320px" className="flex min-w-0 flex-col">
        <ChannelView channelId={id} meId={me.userId} />
      </ResizablePanel>
      {side === null ? null : (
        <>
          <ResizableHandle />
          <ResizablePanel
            id="chat-side"
            defaultSize="36%"
            minSize="280px"
            maxSize="60%"
            className="flex min-w-0 flex-col"
          >
            {side}
          </ResizablePanel>
        </>
      )}
    </ResizablePanelGroup>
  )
}
