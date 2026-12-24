import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type Key } from "react"
import { plural } from "@lingui/core/macro"
import { Trans, useLingui } from "@lingui/react/macro"
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useVirtualizer } from "@tanstack/react-virtual"
import { Link, useNavigate, useParams } from "@tanstack/react-router"
import { Archive, ArrowDown, Compass, Hash, Lock, MessagesSquare } from "lucide-react"
import type { Message } from "@audit/domain/chat/schema"
import type { ChannelId } from "@audit/domain/ids"
import type { RichDoc } from "@audit/domain/tasks/schema"
import { Button } from "@audit/ui/button.tsx"
import { Skeleton } from "@audit/ui/skeleton.tsx"
import { Spinner } from "@audit/ui/spinner.tsx"
import { announce } from "../../lib/announce.ts"
import { callApi } from "../../lib/api.ts"
import { errorKind } from "../../lib/errors.ts"
import { channelQuery, chatKeys, messageChangeKeys, messagesQuery } from "../../lib/chat.ts"
import { sendTyping, usePresence, useRealtimeScopes } from "../../lib/realtime.ts"
import { useRecordRecent } from "../../lib/search.ts"
import { useAiPageContext } from "../ai/ai-store.ts"
import { EmptyState, ErrorMessage } from "../feedback.tsx"
import { ChannelAiMenu, ChannelAiReply, useChannelAi } from "./channel-ai-menu.tsx"
import type { DetailsTab } from "./chat-model.ts"
import { ChannelHeader } from "./channel-header.tsx"
import { channelTitle } from "./channel-title.ts"
import { Composer } from "./composer.tsx"
import { ChannelSettingsDialog, MessageToTaskDialog } from "./dialogs.tsx"
import { MessageItem } from "./message-item.tsx"
import { typingLabel } from "./typing.ts"
import { buildRows, type Row } from "./timeline.ts"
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

const estimateRow = (row: Row | undefined): number => {
  if (row === undefined) return 64
  if (row.kind === "intro") return 120
  if (row.kind === "day") return 40
  if (row.kind === "divider") return 28
  return row.compact ? 28 : 64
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
    () => (messages.data?.pages ?? []).flatMap((page) => page.messages),
    [messages.data],
  )
  const atStart = messages.isSuccess && !messages.hasPreviousPage
  const todayLabel = t`Today`
  const yesterdayLabel = t`Yesterday`
  const locale = i18n.locale
  const rows = useMemo(
    () =>
      buildRows(
        allMessages,
        anchor?.channelId === channelId ? anchor.lastRead : null,
        { today: todayLabel, yesterday: yesterdayLabel, locale },
        atStart,
      ),
    [allMessages, anchor, channelId, todayLabel, yesterdayLabel, locale, atStart],
  )

  const scrollRef = useRef<HTMLDivElement>(null)
  const atBottom = useRef(true)
  const lastSent = useRef<string | null>(null)
  const initialScrolled = useRef(false)
  // The row at the top of the viewport while an older page loads, and its distance from the top.
  // Once the page is in, it is held for a moment while the new rows above are measured.
  const prependAnchor = useRef<{ key: Key; offset: number; settleUntil: number | null } | null>(
    null,
  )
  const seenNewest = useRef<string | null>(null)

  useEffect(() => {
    initialScrolled.current = false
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
      if (row === undefined) return index
      if (row.kind === "message") return row.message.id
      if (row.kind === "day") return `day-${row.day}`
      return row.kind
    },
    // Rows grow after they render (images load, previews resolve): hold the row a prepended
    // page anchored, or stay on the latest message when that is where the reader is. Rows above
    // the viewport are otherwise compensated by the library.
    onChange: (instance) => {
      const pending = prependAnchor.current
      const el = scrollRef.current
      if (pending !== null && pending.settleUntil !== null && el !== null) {
        if (performance.now() < pending.settleUntil) {
          const item = instance.measurementsCache.find((entry) => entry.key === pending.key)
          if (item !== undefined) el.scrollTop = item.start - pending.offset
          return
        }
        prependAnchor.current = null
      }
      stickToBottom()
    },
  })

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
    const pending = prependAnchor.current
    if (pending !== null) {
      // Put the same row back at the same place, whatever was measured or added above it.
      const item = virtualizer.measurementsCache.find((entry) => entry.key === pending.key)
      if (item !== undefined) el.scrollTop = item.start - pending.offset
      if (!messages.isFetchingPreviousPage) pending.settleUntil = performance.now() + 500
    } else if (atBottom.current) {
      el.scrollTop = el.scrollHeight
    }
  }, [rows, virtualizer, messages.isFetchingPreviousPage])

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
    const item = virtualizer.getVirtualItems().find((entry) => entry.end > el.scrollTop)
    prependAnchor.current =
      item === undefined
        ? null
        : { key: item.key, offset: item.start - el.scrollTop, settleUntil: null }
  }

  const onScroll = () => {
    const el = scrollRef.current
    if (el === null) return
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_SLACK
    atBottom.current = bottom
    setShowJump(!bottom)
    if (bottom) setUnseen(0)
    markRead()
    if (messages.isFetchingPreviousPage) captureAnchor(el)
    // A scroll after the page settled is the reader's own: stop holding the row.
    else if (
      prependAnchor.current?.settleUntil != null &&
      performance.now() > prependAnchor.current.settleUntil
    )
      prependAnchor.current = null
    else if (el.scrollTop < 400 && messages.hasPreviousPage) {
      captureAnchor(el)
      void messages.fetchPreviousPage()
    }
  }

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
    <section aria-labelledby={titleId} className="flex min-h-0 flex-1 flex-col bg-surface">
      <ChannelHeader
        data={data}
        titleId={titleId}
        onOpenPane={openPane}
        onSettings={() => setSettings(true)}
        aiMenu={<ChannelAiMenu ai={ai} />}
      />

      <div className="relative min-h-0 flex-1">
        <section
          ref={scrollRef}
          onScroll={onScroll}
          // Focusable so the timeline scrolls from the keyboard (Page Up/Down, arrows).
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
          tabIndex={0}
          aria-label={t`Messages in ${title}`}
          className="h-full overflow-y-auto overscroll-contain outline-none [overflow-anchor:none] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus"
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
                      onOpenThread={(messageId) =>
                        void navigate({
                          to: "/c/$channelId/t/$threadId",
                          params: { channelId, threadId: messageId },
                        })
                      }
                      onCreateTask={(message) => setTaskFrom(message)}
                    />
                  )}
                </div>
              )
            })}
          </div>
          <div className="h-3" />
        </section>
        {messages.isFetchingPreviousPage ? (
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
