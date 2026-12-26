import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type Key,
} from "react"
import { plural } from "@lingui/core/macro"
import { Trans, useLingui } from "@lingui/react/macro"
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useVirtualizer, type Virtualizer } from "@tanstack/react-virtual"
import { Link, useNavigate, useParams } from "@tanstack/react-router"
import { Archive, ArrowDown, Compass, Hash, Lock, MessagesSquare } from "lucide-react"
import type { Message } from "@audit/domain/chat/schema"
import type { ChannelId, MessageId } from "@audit/domain/ids"
import type { RichDoc } from "@audit/domain/tasks/schema"
import { Button } from "@audit/ui/button.tsx"
import { Skeleton } from "@audit/ui/skeleton.tsx"
import { Spinner } from "@audit/ui/spinner.tsx"
import { announce } from "@audit/web-core/announce"
import { callApi } from "@audit/web-core/api"
import { errorKind } from "@audit/web-core/errors"
import {
  channelQuery,
  chatKeys,
  messageChangeKeys,
  messagesQuery,
} from "@audit/web-core/chat/queries"
import { sendTyping } from "@audit/web-core/realtime/connection"
import { usePresence, useRealtimeScopes } from "../../lib/realtime.ts"
import { useRecordRecent } from "../../lib/search.ts"
import { useAiPageContext } from "../ai/ai-store.ts"
import { EmptyState, ErrorMessage, Pending } from "../feedback.tsx"
import { ChannelAiMenu, ChannelAiReply, useChannelAi } from "./channel-ai-menu.tsx"
import type { DetailsTab } from "@audit/web-core/chat/model"
import { ChannelHeader } from "./channel-header.tsx"
import { channelTitle } from "@audit/web-core/chat/channel-title"
import { Composer } from "./composer.tsx"
import { FileDropTarget, useFileDrop } from "./file-drop.tsx"
import { ChannelSettingsDialog, MessageToTaskDialog } from "./dialogs.tsx"
import { MessageItem } from "./message-item.tsx"
import { typingLabel } from "@audit/web-core/chat/typing"
import { buildRows, type Row } from "@audit/web-core/chat/timeline"
import { useWideScreen } from "./use-wide-screen.ts"

/** Turns plain text into one composer paragraph per line. */
const paragraphDoc = (text: string): RichDoc => ({
  type: "doc",
  content: text.split("\n").map((line) => ({
    type: "paragraph",
    content: line === "" ? [] : [{ type: "text", text: line }],
  })),
})

/** Within this distance of the end the timeline counts as "at the latest message". */
const BOTTOM_SLACK = 80
/** Within this distance of the top, the next older page loads. */
const TOP_SLACK = 400

/** A row's virtualizer key: a message's id, or a name starting with ":" for the other rows. */
const rowKey = (row: Row): string => {
  if (row.kind === "message") return row.message.id
  if (row.kind === "day") return `:day-${row.day}`
  return `:${row.kind}`
}

/**
 * The row the reader is on: the first message row that starts at or below `top`, else the one
 * `top` cuts. Day and unread dividers are skipped, because a page of older messages from the same
 * day moves the day's divider to the top of that page, so a divider at the top stays at the top
 * while everything shifts. A message cut by the top edge can change height when a page lands (it
 * joins the group of the page's last message), so the first whole one is preferred. Read from the
 * virtualizer's own keys, so it matches the layout it has, even mid-commit.
 */
const firstMessageAt = (virtualizer: Virtualizer<HTMLDivElement, Element>, top: number) => {
  // Looking the offset up rebuilds `measurementsCache` from the sizes measured since the render.
  const start = virtualizer.getVirtualItemForOffset(top)?.index ?? 0
  const measurements = virtualizer.measurementsCache
  let cut: (typeof measurements)[number] | undefined
  for (let index = start; index < measurements.length; index++) {
    const item = measurements[index]
    if (item === undefined || String(item.key).startsWith(":") || item.end <= top) continue
    if (item.start >= top) return item
    cut ??= item
  }
  return cut
}

/**
 * Heights of rows not measured yet, as one-line rows measure when drawn. An estimate far off (it
 * was 28 px for a compact message that measures 46) moves every row below an older page as the
 * page is measured, and each move is a scroll correction.
 */
const estimateRow = (row: Row | undefined): number => {
  if (row === undefined) return 51
  if (row.kind === "intro") return 120
  if (row.kind === "day") return 46
  if (row.kind === "divider") return 24
  return row.compact ? 46 : 51
}

/** The skeleton of a timeline while the first page loads, shaped like messages. */
function TimelineSkeleton() {
  return (
    <div className="flex h-full flex-col justify-end gap-4 px-4 py-4" aria-busy="true">
      {["w-3/5", "w-2/5", "w-4/5", "w-1/2"].map((width) => (
        <div key={width} className="flex gap-3">
          <Skeleton className="size-8 shrink-0 rounded-md" />
          <div className="flex-1 space-y-2 pt-1">
            <Skeleton className="h-3 w-28" />
            <Skeleton className={`h-3 ${width}`} />
          </div>
        </div>
      ))}
    </div>
  )
}

/** While the header loads: the same frame as a loaded conversation, so nothing shifts. */
function ConversationSkeleton() {
  return (
    <Pending>
      <div className="flex min-h-0 flex-1 flex-col bg-surface" aria-busy="true">
        <div className="flex h-12 shrink-0 items-center border-b border-hairline px-4">
          <Skeleton className="h-4 w-40" />
        </div>
        <div className="min-h-0 flex-1">
          <TimelineSkeleton />
        </div>
        <div className="shrink-0 px-3 pt-5 pb-3 md:px-4">
          <Skeleton className="h-[86px] w-full rounded-lg" />
        </div>
      </div>
    </Pending>
  )
}

interface ChannelViewProps {
  readonly channelId: ChannelId
  readonly meId: string
}

/** A conversation: header, timeline, typing indicator, AI reply and composer. */
export function ChannelView({ channelId, meId }: ChannelViewProps) {
  const { t, i18n } = useLingui()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const wide = useWideScreen()
  const titleId = useId()
  const activeThreadId = useParams({ strict: false, select: (params) => params.threadId })
  const scope = `channel:${channelId}`
  useRecordRecent(channelId)
  useRealtimeScopes([scope])

  const header = useQuery(channelQuery(channelId))
  const messages = useInfiniteQuery(messagesQuery(channelId))
  const viewers = usePresence(scope)
  const [settings, setSettings] = useState(false)
  const [taskFrom, setTaskFrom] = useState<Message | null>(null)
  const [anchor, setAnchor] = useState<{ channelId: string; lastRead: string | null } | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [draft, setDraft] = useState<{ key: number; body: RichDoc } | null>(null)
  const [showJump, setShowJump] = useState(false)
  const [unseen, setUnseen] = useState(0)
  useAiPageContext(channelId)
  const ai = useChannelAi(channelId, (text) =>
    setDraft((previous) => ({ key: (previous?.key ?? 0) + 1, body: paragraphDoc(text) })),
  )

  const channel = header.data?.channel
  useEffect(() => {
    if (channel === undefined) return
    setAnchor((current) =>
      current?.channelId === channelId
        ? current
        : { channelId, lastRead: channel.lastReadMessageId ?? null },
    )
  }, [channel, channelId])

  const allMessages = useMemo(
    // Newest page first, each page oldest message first.
    () => (messages.data?.pages ?? []).toReversed().flatMap((page) => page.messages),
    [messages.data],
  )
  const atStart = messages.isSuccess && !messages.hasNextPage
  const todayLabel = t`Today`
  const yesterdayLabel = t`Yesterday`
  const locale = i18n.locale
  const rows = useMemo(
    () =>
      buildRows(
        allMessages,
        anchor?.channelId === channelId ? anchor.lastRead : null,
        meId,
        { today: todayLabel, yesterday: yesterdayLabel, locale },
        atStart,
      ),
    [allMessages, anchor, channelId, meId, todayLabel, yesterdayLabel, locale, atStart],
  )

  const scrollRef = useRef<HTMLDivElement>(null)
  const atBottom = useRef(true)
  const lastSent = useRef<string | null>(null)
  const initialScrolled = useRef(false)
  // From the moment an older page is asked for: the message row the reader is on and its distance
  // from the top of the viewport. Put back there once the page has `landed`, then held there while
  // the rows around it are measured, until the reader scrolls.
  const readingAnchor = useRef<{ key: Key; offset: number; landed: boolean } | null>(null)
  const [, redraw] = useReducer((count: number) => count + 1, 0)
  const seenNewest = useRef<string | null>(null)

  useEffect(() => {
    initialScrolled.current = false
    readingAnchor.current = null
    lastSent.current = null
    atBottom.current = true
    seenNewest.current = null
    setShowJump(false)
    setUnseen(0)
  }, [channelId])

  const stickToBottom = () => {
    const el = scrollRef.current
    if (el !== null && atBottom.current && initialScrolled.current) el.scrollTop = el.scrollHeight
  }

  // oxlint-disable-next-line react/incompatible-library
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => estimateRow(rows[index]),
    overscan: 8,
    getItemKey: (index) => {
      const row = rows[index]
      return row === undefined ? `:${index}` : rowKey(row)
    },
    // Rows grow after they render (images load, previews resolve, a message opens for editing):
    // stay on the latest message when that is where the reader is.
    onChange: stickToBottom,
  })

  // Rows measured or resized above the reader's message row (the held one, else `firstMessageAt`)
  // move the scroll position by the same amount, so that row stays still: a page of older messages
  // measuring in, images loading, an edit above. The library's default leaves out rows that span
  // the top edge and any row while scrolling up, which made the view jump during a fast scroll up.
  useLayoutEffect(() => {
    virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, instance) => {
      const held = readingAnchor.current
      if (held !== null) {
        // The virtualizer's own keys, so the index matches its layout even mid-commit.
        const { count, getItemKey } = instance.options
        for (let index = 0; index < count; index++) {
          if (getItemKey(index) === held.key) return item.index < index
        }
      }
      const top = instance.scrollOffset ?? 0
      const reading = firstMessageAt(instance, top)
      return reading === undefined ? item.start < top : item.index < reading.index
    }
  }, [virtualizer])

  // Initial position: the divider if there is unread history, otherwise the newest message.
  useLayoutEffect(() => {
    if (initialScrolled.current || anchor?.channelId !== channelId || !messages.isSuccess) return
    initialScrolled.current = true
    const dividerIndex = rows.findIndex((row) => row.kind === "divider")
    if (dividerIndex >= 0 && dividerIndex < rows.length - 1) {
      // Stay at the divider: the follow-to-bottom effect must not override it.
      atBottom.current = false
      setShowJump(true)
      virtualizer.scrollToIndex(dividerIndex, { align: "start" })
    } else if (rows.length > 0) {
      virtualizer.scrollToIndex(rows.length - 1, { align: "end" })
    }
  }, [anchor, channelId, rows, virtualizer, messages.isSuccess])

  // Keep the viewport still when older pages are prepended; follow new messages at the bottom.
  useLayoutEffect(() => {
    const el = scrollRef.current
    // Wait for the initial position (it needs the read anchor) before following anything.
    if (el === null || !initialScrolled.current) return
    const anchor = readingAnchor.current
    if (anchor !== null && !anchor.landed) {
      if (messages.isFetchingNextPage) return
      anchor.landed = true
      // Put the same row back at the same place, whatever was added above it. The new rows drawn
      // at the old position were measured since the render: `getTotalSize` rebuilds the layout
      // from those sizes (`measurementsCache` alone is rebuilt lazily). The virtualizer learns
      // the position now, not at the next scroll event, so the rows it measures before then are
      // compensated from here instead of from the old position.
      virtualizer.getTotalSize()
      const item = virtualizer.measurementsCache.find((entry) => entry.key === anchor.key)
      if (item === undefined) return
      el.scrollTop = item.start - anchor.offset
      virtualizer.scrollOffset = el.scrollTop
      // The rows drawn are those of the old position; an update from a layout effect renders
      // before the paint, so the first frame shows the rows around the held one, not a gap.
      redraw()
    } else if (atBottom.current) {
      el.scrollTop = el.scrollHeight
    }
  }, [rows, virtualizer, messages.isFetchingNextPage])

  // The composer growing, the AI reply opening or the phone keyboard shrink the timeline: keep
  // the last message in view when it was in view.
  useEffect(() => {
    const el = scrollRef.current
    if (el === null) return
    const observer = new ResizeObserver(() => stickToBottom())
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // New messages from others: counted on the jump button while reading history, and announced
  // through the shell's live region in one polite summary per batch (never the whole list again).
  // Thread replies are said by the open thread, not here.
  // An empty channel counts as seen up to "", so its very first message is said too.
  useEffect(() => {
    if (!messages.isSuccess) return
    const newest = allMessages.at(-1)?.id ?? ""
    const previous = seenNewest.current
    seenNewest.current = newest
    if (previous === null || newest <= previous) return
    const fresh = allMessages.filter(
      (message) =>
        message.id > previous &&
        message.author.id !== meId &&
        message.deletedAt === null &&
        message.threadRootId === null,
    )
    const [first] = fresh
    if (first === undefined) return
    if (!atBottom.current) setUnseen((count) => count + fresh.length)
    const names = [...new Set(fresh.map((message) => message.author.name))]
    const excerpt =
      first.bodyText.length > 140 ? `${first.bodyText.slice(0, 140)}…` : first.bodyText
    announce(
      fresh.length === 1
        ? t`${first.author.name}: ${excerpt}`
        : names.length <= 3
          ? t`${fresh.length} new messages from ${names.join(", ")}`
          : t`${fresh.length} new messages`,
    )
  }, [allMessages, messages.isSuccess, meId, t])

  const markRead = () => {
    const el = scrollRef.current
    const newest = allMessages[allMessages.length - 1]
    // Before the initial position is set the list is unmeasured and reads as "at bottom".
    if (el === null || newest === undefined || anchor?.channelId !== channelId) return
    if (!initialScrolled.current) return
    if (lastSent.current === newest.id) return
    if (document.visibilityState !== "visible") return
    if (el.scrollHeight - el.scrollTop - el.clientHeight > BOTTOM_SLACK) return
    lastSent.current = newest.id
    void callApi((api) =>
      api.chat.markRead({ params: { channelId }, payload: { messageId: newest.id } }),
    )
      .then(() => queryClient.invalidateQueries({ queryKey: chatKeys.channels }))
      .catch(() => {
        lastSent.current = null
      })
  }

  useEffect(() => {
    markRead()
  })

  useEffect(() => {
    const onVisible = () => markRead()
    document.addEventListener("visibilitychange", onVisible)
    return () => document.removeEventListener("visibilitychange", onVisible)
  })

  const captureAnchor = (el: HTMLElement) => {
    const item = firstMessageAt(virtualizer, el.scrollTop)
    readingAnchor.current =
      item === undefined
        ? null
        : { key: item.key, offset: item.start - el.scrollTop, landed: false }
  }

  /** Lets go of a landed page's row once a scroll moved it: that one is the reader's own. */
  const releaseAnchor = (el: HTMLElement) => {
    const held = readingAnchor.current
    if (held === null || !held.landed) return
    // A correction (ours, or the virtualizer's for a row measured above) leaves the row in place.
    virtualizer.getTotalSize()
    const item = virtualizer.measurementsCache.find((entry) => entry.key === held.key)
    if (item === undefined || Math.abs(item.start - el.scrollTop - held.offset) > 1) {
      readingAnchor.current = null
    }
  }

  /** Loads the next older page when the top is in reach; the reader's row is held meanwhile. */
  const loadOlderNearTop = (el: HTMLElement) => {
    if (el.scrollTop >= TOP_SLACK || !messages.hasNextPage) return
    captureAnchor(el)
    // A call while a page is on its way joins it instead of starting over.
    void messages.fetchNextPage({ cancelRefetch: false })
  }

  // A page that lands with the top still in reach (a fast scroll up, Home, or a page shorter than
  // the viewport) asks for the next one: the view stays still, so no scroll event would.
  useEffect(() => {
    const el = scrollRef.current
    if (el === null || !initialScrolled.current || messages.isFetchingNextPage) return
    loadOlderNearTop(el)
    // Runs when a page is in (`rows`); `loadOlderNearTop` reads the query's current state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, messages.hasNextPage, messages.isFetchingNextPage])

  const onScroll = () => {
    const el = scrollRef.current
    if (el === null) return
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_SLACK
    atBottom.current = bottom
    setShowJump(!bottom)
    if (bottom) setUnseen(0)
    markRead()
    // While a page loads, follow the reader: the row to hold is the one they are on when it lands.
    if (messages.isFetchingNextPage) {
      captureAnchor(el)
      return
    }
    releaseAnchor(el)
    loadOlderNearTop(el)
  }

  const openThread = useCallback(
    (messageId: MessageId) =>
      void navigate({
        to: "/c/$channelId/t/$threadId",
        params: { channelId, threadId: messageId },
      }),
    [navigate, channelId],
  )

  const jumpToLatest = () => {
    atBottom.current = true
    setShowJump(false)
    setUnseen(0)
    virtualizer.scrollToIndex(rows.length - 1, { align: "end" })
  }

  const invalidateChannel = () =>
    Promise.all(
      messageChangeKeys(channelId).map((key) => queryClient.invalidateQueries({ queryKey: key })),
    )

  const join = useMutation({
    mutationFn: () => callApi((api) => api.chat.joinChannel({ params: { channelId } })),
    onSuccess: () => {
      const joined = header.data?.channel
      if (joined !== undefined) announce(t`You joined ${channelTitle(joined)}`)
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: chatKeys.channels }),
        queryClient.invalidateQueries({ queryKey: chatKeys.browse }),
        queryClient.invalidateQueries({ queryKey: chatKeys.channel(channelId) }),
      ])
    },
    onError: (caught) => setError(caught),
  })

  const typing = viewers.filter((viewer) => viewer.typing && viewer.userId !== meId)
  const attachFiles = useRef<((files: ReadonlyArray<File>) => void) | null>(null)
  const { over: dropping, dropProps } = useFileDrop(
    header.data?.channel.isMember === true && header.data.channel.archivedAt === null
      ? (files) => attachFiles.current?.(files)
      : null,
  )

  if (header.isPending) return <ConversationSkeleton />
  if (header.isError) {
    const kind = errorKind(header.error)
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-surface">
        {wide ? null : (
          <div className="flex h-12 shrink-0 items-center border-b border-hairline px-2">
            <Button variant="ghost" size="sm" render={<Link to="/chat" />}>
              <Trans>Back to chat</Trans>
            </Button>
          </div>
        )}
        <div className="m-auto w-full max-w-md p-4">
          {kind === "forbidden" || kind === "notFound" ? (
            <EmptyState
              icon={Lock}
              title={t`You can’t open this conversation`}
              description={t`It may be private, or it no longer exists. Public channels can be joined from Browse channels.`}
              action={
                <Button variant="outline" render={<Link to="/chat" />}>
                  <Compass aria-hidden />
                  <Trans>Back to chat</Trans>
                </Button>
              }
            />
          ) : (
            <ErrorMessage error={header.error} onRetry={() => void header.refetch()} />
          )}
        </div>
      </div>
    )
  }

  const data = header.data
  const isMember = data.channel.isMember
  const archived = data.channel.archivedAt !== null
  const title = channelTitle(data.channel)
  const isDm = data.channel.kind === "dm" || data.channel.kind === "group_dm"
  const openPane = (pane: DetailsTab) =>
    void navigate({ to: "/c/$channelId", params: { channelId }, search: { pane } })

  const intro = (
    <div className="px-4 pt-8 pb-4">
      <div className="mb-3 flex size-10 items-center justify-center rounded-lg bg-recessed text-fg-muted">
        {data.channel.kind === "private" ? (
          <Lock aria-hidden className="size-5" />
        ) : isDm ? (
          <MessagesSquare aria-hidden className="size-5" />
        ) : (
          <Hash aria-hidden className="size-5" />
        )}
      </div>
      <p className="text-lg font-semibold text-fg-strong">
        {isDm ? (
          <Trans>This is the start of your conversation with {title}.</Trans>
        ) : (
          <Trans>This is the very beginning of {title}.</Trans>
        )}
      </p>
      {data.channel.topic.trim() === "" ? null : (
        <p className="mt-1 text-base text-fg-muted">{data.channel.topic}</p>
      )}
      {allMessages.length === 0 && isMember && !archived ? (
        <p className="mt-1 text-base text-fg-muted">
          <Trans>No messages yet. Say hello below.</Trans>
        </p>
      ) : null}
    </div>
  )

  return (
    <section
      aria-labelledby={titleId}
      className="relative flex min-h-0 flex-1 flex-col bg-surface"
      {...dropProps}
    >
      {dropping ? <FileDropTarget /> : null}
      <ChannelHeader
        data={data}
        titleId={titleId}
        onOpenPane={openPane}
        onSettings={() => setSettings(true)}
        aiMenu={<ChannelAiMenu ai={ai} />}
      />

      <div className="relative min-h-0 flex-1">
        {/* A focusable scroll region: it takes the scrolling keys, Home among them (below). */}
        {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
        <section
          ref={scrollRef}
          onScroll={onScroll}
          onKeyDown={(event) => {
            // Home is the top of what is loaded. The browser's own Home targets the top of the
            // rows as estimated, and rows measured on the way (each correction holding the row
            // read) stop it short of the top. The virtualizer's command re-aims at the first row
            // as rows are measured. Inside a row (a message being edited) Home moves the caret.
            if (event.key !== "Home" || event.target !== event.currentTarget) return
            if (event.altKey || event.shiftKey) return
            event.preventDefault()
            virtualizer.scrollToIndex(0, { align: "start" })
          }}
          // Focusable so the timeline scrolls from the keyboard (Page Up/Down, arrows).
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
          tabIndex={0}
          aria-label={t`Messages in ${title}`}
          className="h-full overflow-y-auto overscroll-contain [overflow-anchor:none] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus"
        >
          {messages.isPending ? <TimelineSkeleton /> : null}
          {messages.isError ? (
            <div className="p-4">
              <ErrorMessage error={messages.error} onRetry={() => void messages.refetch()} />
            </div>
          ) : null}
          <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((item) => {
              const row = rows[item.index]
              if (row === undefined) return null
              return (
                <div
                  key={item.key}
                  data-index={item.index}
                  ref={virtualizer.measureElement}
                  className="absolute start-0 top-0 w-full"
                  style={{ transform: `translateY(${item.start}px)` }}
                >
                  {row.kind === "intro" ? (
                    intro
                  ) : row.kind === "day" ? (
                    <div className="flex items-center gap-3 px-4 pt-4 pb-2">
                      <span className="h-px flex-1 bg-hairline" />
                      <span className="rounded-full border border-hairline bg-surface px-2.5 py-0.5 text-xs font-medium text-fg-muted">
                        {row.label}
                      </span>
                      <span className="h-px flex-1 bg-hairline" />
                    </div>
                  ) : row.kind === "divider" ? (
                    <div className="flex items-center gap-2 px-4 py-1">
                      <span className="h-px flex-1 bg-danger/60" />
                      <span className="text-xs font-semibold text-danger">
                        <Trans>New messages</Trans>
                      </span>
                    </div>
                  ) : (
                    <MessageItem
                      message={row.message}
                      compact={row.compact}
                      channelId={channelId}
                      meId={meId}
                      canPin
                      threadActive={row.message.id === activeThreadId}
                      onOpenThread={openThread}
                      onCreateTask={setTaskFrom}
                    />
                  )}
                </div>
              )
            })}
          </div>
          <div className="h-3" />
        </section>
        {messages.isFetchingNextPage ? (
          <p className="pointer-events-none absolute top-2 start-1/2 z-10 flex -translate-x-1/2 items-center gap-2 rounded-full border border-line bg-surface px-3 py-1 text-xs text-fg-muted shadow-sm rtl:translate-x-1/2">
            <Spinner className="size-3" />
            <Trans>Loading older messages…</Trans>
          </p>
        ) : null}
        {showJump && rows.length > 0 ? (
          <Button
            variant="outline"
            size="sm"
            className="absolute bottom-3 start-1/2 z-10 -translate-x-1/2 rounded-full shadow-md rtl:translate-x-1/2"
            onClick={jumpToLatest}
          >
            <ArrowDown aria-hidden />
            {unseen > 0
              ? plural(unseen, { one: "# new message", other: "# new messages" })
              : t`Jump to latest`}
          </Button>
        ) : null}
      </div>

      <ChannelAiReply ai={ai} />

      <div className="shrink-0 px-3 pb-3 md:px-4">
        <p className="h-5 truncate text-xs leading-5 text-fg-muted" aria-live="polite">
          {typing.length === 0 ? null : typingLabel(typing.map((viewer) => viewer.name))}
        </p>
        {archived ? (
          <p className="flex items-center gap-2 rounded-lg border border-hairline bg-elevated px-3 py-3 text-sm text-fg-muted">
            <Archive className="size-4 shrink-0" aria-hidden />
            <Trans>This channel is archived. It can be read, but no one can post in it.</Trans>
          </p>
        ) : isMember ? (
          <Composer
            channelId={channelId}
            key={`${channelId}:${draft?.key ?? 0}`}
            initial={draft?.body}
            draftKey={`channel:${channelId}`}
            docParentId={data.channel.projectId}
            attachFilesRef={attachFiles}
            placeholder={t`Message ${title}`}
            submitLabel={t`Send`}
            onTyping={(typingNow) => sendTyping(scope, typingNow)}
            onSubmit={async (body: RichDoc) => {
              atBottom.current = true
              await callApi((api) =>
                api.chat.postMessage({ params: { channelId }, payload: { body } }),
              )
              await invalidateChannel()
            }}
          />
        ) : data.channel.kind === "public" ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-hairline bg-elevated px-3 py-2 text-sm">
            <span className="text-fg-muted">
              <Trans>You are viewing this channel without joining it.</Trans>
            </span>
            <Button size="sm" disabled={join.isPending} onClick={() => join.mutate()}>
              <Trans>Join channel</Trans>
            </Button>
          </div>
        ) : null}
        {error === null ? null : <ErrorMessage error={error} />}
      </div>

      <ChannelSettingsDialog
        open={settings}
        onOpenChange={setSettings}
        channelId={channelId}
        meId={meId}
      />
      <MessageToTaskDialog
        message={taskFrom}
        onOpenChange={(open) => {
          if (!open) setTaskFrom(null)
        }}
      />
    </section>
  )
}
