import { useEffect, useRef, type KeyboardEvent } from "react"
import { createFileRoute, Outlet, useMatchRoute, useNavigate } from "@tanstack/react-router"
import type { ChannelId } from "@audit/domain/ids"
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@audit/ui/resizable.tsx"
import { ChannelDetails } from "../components/chat/channel-details.tsx"
import { ChannelView } from "../components/chat/channel-view.tsx"
import { DETAILS_TABS, writeLastChannel, type DetailsTab } from "../components/chat/chat-model.ts"
import { readPanelLayout, writePanelLayout } from "../components/chat/panel-layout.ts"
import { useWideScreen } from "../components/chat/use-wide-screen.ts"

const SIDE_LAYOUT_KEY = "audit.chatSidePanel"
/** Frames to wait for a side panel's content (a thread still loading) before giving up. */
const FOCUS_FRAMES = 120

/**
 * Moves focus into a side panel that just opened: a thread's reply composer, else the panel's
 * heading (made focusable for it). Tries each frame while the content loads.
 */
const focusInto = (panel: HTMLElement | null, frame = 0) => {
  // A thread's composer focuses itself as it mounts; nothing to do once focus is inside.
  if (panel !== null && panel.contains(document.activeElement)) return
  const target =
    panel?.querySelector<HTMLElement>("[contenteditable='true']") ??
    panel?.querySelector<HTMLElement>("h1, h2, h3")
  if (target === null || target === undefined) {
    if (frame < FOCUS_FRAMES) requestAnimationFrame(() => focusInto(panel, frame + 1))
    return
  }
  if (target.isContentEditable || target.tabIndex >= 0) target.focus()
  else {
    target.tabIndex = -1
    target.focus()
  }
}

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
  const navigate = useNavigate()
  const thread = matchRoute({ to: "/c/$channelId/t/$threadId", fuzzy: true })
  const inThread = thread !== false
  const id = channelId as ChannelId

  useEffect(() => {
    writeLastChannel(channelId)
  }, [channelId])

  // Opening a thread or the details moves focus into the panel; closing it (Escape or its close
  // button) gives focus back to the control that opened it.
  const sideRef = useRef<HTMLDivElement>(null)
  const opener = useRef<HTMLElement | null>(null)
  const sideKey = inThread ? `thread:${thread.threadId}` : (pane ?? null)
  useEffect(() => {
    if (sideKey === null) {
      const back = opener.current
      opener.current = null
      const current = document.activeElement
      if (back?.isConnected === true && (current === null || current === document.body)) {
        back.focus()
      }
      return
    }
    const current = document.activeElement
    if (
      opener.current === null &&
      current instanceof HTMLElement &&
      current !== document.body &&
      sideRef.current?.contains(current) !== true
    ) {
      opener.current = current
    }
    focusInto(sideRef.current)
  }, [sideKey])
  // The editor closes its suggestion list on Escape before the event bubbles here, so whether a
  // list was open is read on the way down.
  const listOpenOnEscape = useRef(false)
  const noteOpenList = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape") return
    listOpenOnEscape.current =
      sideRef.current?.querySelector("[role='listbox']:not([hidden])") != null
  }
  const closeOnEscape = (event: KeyboardEvent<HTMLDivElement>) => {
    // Popups inside the panel render elsewhere in the page; their Escape is theirs.
    if (event.key !== "Escape") return
    const panelEl = sideRef.current
    if (!(event.target instanceof Element) || panelEl?.contains(event.target) !== true) return
    // The editor marks every key it sees as handled; an open suggestion list is what Escape
    // closes there, and that list sits inside the panel.
    const inEditor = event.target.closest("[contenteditable='true']") !== null
    if (event.defaultPrevented && !(inEditor && !listOpenOnEscape.current)) return
    event.preventDefault()
    void navigate({ to: "/c/$channelId", params: { channelId } })
  }

  const panel = inThread ? (
    <Outlet />
  ) : pane === undefined ? null : (
    <ChannelDetails channelId={id} meId={me.userId} tab={pane} />
  )
  const side =
    panel === null ? null : (
      // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- Escape from anywhere in the panel closes it
      <div
        ref={sideRef}
        className="flex min-h-0 min-w-0 flex-1 flex-col"
        onKeyDownCapture={noteOpenList}
        onKeyDown={closeOnEscape}
      >
        {panel}
      </div>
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
