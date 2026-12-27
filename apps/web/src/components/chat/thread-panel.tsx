import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { plural } from "@lingui/core/macro"
import { Trans, useLingui } from "@lingui/react/macro"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { Bell, BellOff, FilePlus } from "lucide-react"
import type { ChannelId, MessageId } from "@audit/domain/ids"
import type { RichDoc } from "@audit/domain/tasks/schema"
import { Button } from "@audit/ui/button.tsx"
import { Skeleton } from "@audit/ui/skeleton.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "@audit/ui/tooltip.tsx"
import { announce } from "@audit/web-core/announce"
import { callApi } from "@audit/web-core/api"
import {
  channelQuery,
  chatKeys,
  messageChangeKeys,
  threadQuery,
} from "@audit/web-core/chat/queries"
import { ErrorMessage } from "../feedback.tsx"
import { SidePaneHeader } from "./channel-details.tsx"
import { channelTitle } from "@audit/web-core/chat/channel-title"
import { Composer } from "./composer.tsx"
import { FileDropTarget, useFileDrop } from "./file-drop.tsx"
import { MessageItem } from "./message-item.tsx"
import { continuesGroup } from "@audit/web-core/chat/timeline"

const BOTTOM_SLACK = 80

interface ThreadPanelProps {
  readonly channelId: ChannelId
  readonly rootId: MessageId
  readonly meId: string
}

/** The thread pane: the root message, its replies, follow, create doc, and a reply box. */
export function ThreadPanel({ channelId, rootId, meId }: ThreadPanelProps) {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const thread = useQuery(threadQuery(rootId))
  const channel = useQuery(channelQuery(channelId)).data?.channel
  // DM and group DM threads cannot become docs, so the action only shows once the channel is known.
  const canCreateDoc = channel !== undefined && channel.kind !== "dm" && channel.kind !== "group_dm"
  const scrollRef = useRef<HTMLDivElement>(null)
  const atBottom = useRef(true)
  const lastSent = useRef<string | null>(null)
  const seenNewest = useRef<string | null>(null)
  const [error, setError] = useState<unknown>(null)

  const data = thread.data
  const replies = useMemo(() => data?.replies.messages ?? [], [data])
  const newest = replies.length > 0 ? replies[replies.length - 1]?.id : thread.data?.root.id
  const readId = thread.data?.lastReadId ?? null

  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: chatKeys.thread(rootId) }),
      queryClient.invalidateQueries({ queryKey: chatKeys.threads }),
      ...messageChangeKeys(channelId).map((key) =>
        queryClient.invalidateQueries({ queryKey: key }),
      ),
    ])

  // Monotonic thread read: only the newest reply id is ever sent, and only while visible at the bottom.
  useEffect(() => {
    const el = scrollRef.current
    if (el === null || newest === undefined || newest === readId) return
    if (lastSent.current === newest) return
    if (document.visibilityState !== "visible") return
    if (el.scrollHeight - el.scrollTop - el.clientHeight > BOTTOM_SLACK) return
    lastSent.current = newest
    void callApi((api) => api.chat.threadMarkRead({ params: { messageId: rootId } }))
      .then(() => queryClient.invalidateQueries({ queryKey: chatKeys.threads }))
      .catch(() => {
        lastSent.current = null
      })
  })

  // Opening a thread shows its latest reply; later replies are followed while at the bottom.
  // (The route keys this pane by thread, so a new thread starts at the bottom again.)
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (el !== null && atBottom.current) el.scrollTop = el.scrollHeight
  })

  // Images and previews load after the first paint, and the reply box grows: stay at the bottom.
  useEffect(() => {
    const el = scrollRef.current
    const content = el?.firstElementChild
    if (el === null || content === null || content === undefined) return
    const observer = new ResizeObserver(() => {
      if (atBottom.current) el.scrollTop = el.scrollHeight
    })
    observer.observe(el)
    observer.observe(content)
    return () => observer.disconnect()
  }, [])

  // A polite summary of new replies from others, through the shell's live region.
  // A thread without replies counts as seen up to "", so its first reply is said too.
  useEffect(() => {
    if (!thread.isSuccess) return
    const last = replies.at(-1)?.id ?? ""
    const previous = seenNewest.current
    seenNewest.current = last
    if (previous === null || last <= previous) return
    const fresh = replies.filter(
      (reply) => reply.id > previous && reply.author.id !== meId && reply.deletedAt === null,
    )
    const [first] = fresh
    if (first === undefined) return
    announce(
      fresh.length === 1
        ? t`Reply from ${first.author.name}: ${first.bodyText.slice(0, 140)}`
        : t`${fresh.length} new replies`,
    )
  }, [replies, thread.isSuccess, meId, t])

  const follow = useMutation({
    mutationFn: () =>
      thread.data?.following
        ? callApi((api) => api.chat.unfollowThread({ params: { messageId: rootId } }))
        : callApi((api) => api.chat.followThread({ params: { messageId: rootId } })),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: chatKeys.thread(rootId) }),
    onError: (caught) => setError(caught),
  })

  const createDoc = useMutation({
    mutationFn: () =>
      callApi((api) =>
        api.chat.threadToDoc({
          params: { messageId: rootId },
          payload: {
            projectId: null,
            ...(thread.data === undefined
              ? {}
              : { title: thread.data.root.bodyText.slice(0, 120) }),
          },
        }),
      ),
    onSuccess: (created) => {
      if (created.docId === undefined) return
      void navigate({ to: "/docs/$docId", params: { docId: created.docId } })
    },
    onError: (caught) => setError(caught),
  })

  const following = thread.data?.following ?? false
  const archived = channel !== undefined && channel.archivedAt !== null
  const attachFiles = useRef<((files: ReadonlyArray<File>) => void) | null>(null)
  const { over: dropping, dropProps } = useFileDrop(
    archived ? null : (files) => attachFiles.current?.(files),
  )

  return (
    <aside
      aria-label={t`Thread`}
      className="relative flex h-full min-h-0 flex-1 flex-col bg-surface"
      {...dropProps}
    >
      {dropping ? <FileDropTarget /> : null}
      <SidePaneHeader
        title={t`Thread`}
        subtitle={channel === undefined ? undefined : channelTitle(channel)}
        channelId={channelId}
        backLabel={t`Back to channel`}
        closeLabel={t`Close thread`}
        actions={
          <>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-fg-muted max-md:min-w-11"
                    aria-pressed={following}
                    disabled={!thread.isSuccess || follow.isPending}
                    onClick={() => follow.mutate()}
                  />
                }
              >
                {following ? <BellOff aria-hidden /> : <Bell aria-hidden />}
                <span className="max-lg:sr-only">
                  {following ? <Trans>Following</Trans> : <Trans>Follow</Trans>}
                </span>
              </TooltipTrigger>
              <TooltipContent>
                {following ? t`Stop following this thread` : t`Get notified of new replies`}
              </TooltipContent>
            </Tooltip>
            {canCreateDoc ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-fg-muted max-md:min-w-11"
                      disabled={!thread.isSuccess || createDoc.isPending}
                      onClick={() => createDoc.mutate()}
                    />
                  }
                >
                  <FilePlus aria-hidden />
                  <span className="max-lg:sr-only">
                    <Trans>Create doc</Trans>
                  </span>
                </TooltipTrigger>
                <TooltipContent>{t`Turn this thread into a doc`}</TooltipContent>
              </Tooltip>
            ) : null}
          </>
        }
      />
      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
        onScroll={() => {
          const el = scrollRef.current
          if (el !== null)
            atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_SLACK
        }}
      >
        <div className="pb-3">
          {thread.isPending ? (
            <div className="space-y-4 p-4" aria-busy="true">
              {["w-3/5", "w-2/5", "w-1/2"].map((width) => (
                <div key={width} className="flex gap-3">
                  <Skeleton className="size-8 shrink-0 rounded-md" />
                  <div className="flex-1 space-y-2 pt-1">
                    <Skeleton className="h-3 w-24" />
                    <Skeleton className={`h-3 ${width}`} />
                  </div>
                </div>
              ))}
            </div>
          ) : null}
          {thread.isError ? (
            <div className="p-4">
              <ErrorMessage error={thread.error} onRetry={() => void thread.refetch()} />
            </div>
          ) : null}
          {thread.data === undefined ? null : (
            <>
              <div className="pt-2 pb-1">
                <MessageItem message={thread.data.root} channelId={channelId} meId={meId} canPin />
              </div>
              <div className="flex items-center gap-3 px-4 py-2">
                <span className="shrink-0 text-xs font-medium text-fg-muted">
                  {replies.length === 0
                    ? t`No replies yet`
                    : plural(replies.length, { one: "# reply", other: "# replies" })}
                </span>
                <span className="h-px flex-1 bg-hairline" />
              </div>
              {replies.map((message, index) => {
                const compact = continuesGroup(replies[index - 1], message)
                return (
                  <MessageItem
                    key={message.id}
                    message={message}
                    compact={compact}
                    channelId={channelId}
                    meId={meId}
                    canPin
                  />
                )
              })}
            </>
          )}
        </div>
      </div>
      <div className="shrink-0 px-3 pt-2 pb-3 md:px-4">
        {archived ? (
          <p className="rounded-lg border border-hairline bg-elevated px-3 py-3 text-sm text-fg-muted">
            <Trans>This channel is archived. It can be read, but no one can post in it.</Trans>
          </p>
        ) : (
          <Composer
            key={rootId}
            // Opening a thread is for replying: typing goes straight into it.
            focusOnMount
            channelId={channelId}
            draftKey={`thread:${rootId}`}
            attachFilesRef={attachFiles}
            docParentId={channel?.projectId ?? null}
            placeholder={t`Reply in thread`}
            submitLabel={t`Send`}
            onSubmit={async (body: RichDoc) => {
              atBottom.current = true
              await callApi((api) =>
                api.chat.postMessage({
                  params: { channelId },
                  payload: { body, threadRootId: rootId },
                }),
              )
              await refresh()
            }}
          />
        )}
        {error === null ? null : <ErrorMessage error={error} />}
      </div>
    </aside>
  )
}
