import type { Message, ThreadView } from "@audit/domain/chat/schema"
import type { InfiniteData } from "@tanstack/query-core"
import { infiniteQueryOptions, queryOptions } from "../query.ts"
import type { ChannelId, MessageId, UserId } from "@audit/domain/ids"
import { callApi } from "../api.ts"
import { LOADED_STALE_TIME } from "../queries.ts"
import { reloadWindows, WINDOW_PAGE } from "./open-windows.ts"

/**
 * Chat query keys. Every channel key starts with `["chat", "channel", channelId]`, so one prefix
 * covers its header and pins. A channel's messages are not queries: they live in the runs of
 * `window.ts`, which realtime patches.
 */
export const chatKeys = {
  channels: ["chat", "channels"] as const,
  browse: ["chat", "browse"] as const,
  channel: (channelId: ChannelId) => ["chat", "channel", channelId] as const,
  pins: (channelId: ChannelId) => ["chat", "channel", channelId, "pins"] as const,
  threads: ["chat", "threads"] as const,
  thread: (messageId: MessageId) => ["chat", "thread", messageId] as const,
  saved: ["chat", "saved"] as const,
  /** Apart from `channels`: a burst of messages asks the list each time, this once a second. */
  unreadCount: ["chat", "unread-count"] as const,
  adminChannel: (channelId: ChannelId) => ["chat", "admin", channelId] as const,
  adminMemberChannels: (userId: UserId) => ["chat", "admin", "member", userId] as const,
  /** Refetched when the connection could not resume: the runs load their newest page again. */
  windows: ["chat", "windows"] as const,
}

export const channelsQuery = queryOptions({
  queryKey: chatKeys.channels,
  queryFn: () => callApi((api) => api.chat.channels()),
  staleTime: LOADED_STALE_TIME,
})

/**
 * The unread messages across the person's channels and direct messages, for the Chat entry on
 * pages outside chat, and the channels it follows to stay current (`chat/realtime.ts`). Realtime
 * invalidates it, so a row that shows it again does not ask for it again.
 */
export const chatUnreadCountQuery = queryOptions({
  queryKey: chatKeys.unreadCount,
  queryFn: () => callApi((api) => api.chatUnread.count()),
  staleTime: LOADED_STALE_TIME,
})

export const browseQuery = queryOptions({
  queryKey: chatKeys.browse,
  queryFn: () => callApi((api) => api.chat.browse()),
})

export const channelQuery = (channelId: ChannelId) =>
  queryOptions({
    queryKey: chatKeys.channel(channelId),
    queryFn: () => callApi((api) => api.chat.channel({ params: { channelId } })),
    staleTime: LOADED_STALE_TIME,
    // A refused channel is not asked for again by each part of the page that reads it.
    retryOnMount: false,
    retry: false,
  })

export const adminChannelQuery = (channelId: ChannelId) =>
  queryOptions({
    queryKey: chatKeys.adminChannel(channelId),
    queryFn: () => callApi((api) => api.chat.adminChannel({ params: { channelId } })),
    retry: false,
  })

/** A member's private channels as the admin read path lists them (never their DMs). */
export const adminMemberChannelsQuery = (userId: UserId) =>
  queryOptions({
    queryKey: chatKeys.adminMemberChannels(userId),
    queryFn: () => callApi((api) => api.chat.adminMemberChannels({ params: { userId } })),
  })

export const pinsQuery = (channelId: ChannelId) =>
  queryOptions({
    queryKey: chatKeys.pins(channelId),
    queryFn: () => callApi((api) => api.chat.pins({ params: { channelId } })),
  })

/**
 * A thread, its newest replies first: each further page holds the replies before the last one,
 * so a refetch (a live change) brings every page held up to date, not only the newest.
 */
export const threadQuery = (messageId: MessageId) =>
  infiniteQueryOptions({
    queryKey: chatKeys.thread(messageId),
    queryFn: ({ pageParam }) =>
      callApi((api) =>
        api.chat.thread({
          params: { messageId },
          query:
            pageParam === null ? { limit: WINDOW_PAGE } : { before: pageParam, limit: WINDOW_PAGE },
        }),
      ),
    initialPageParam: null as MessageId | null,
    getNextPageParam: (view) =>
      view.replies.hasOlder ? (view.replies.messages[0]?.id ?? null) : null,
  })

export type ThreadPages = InfiniteData<ThreadView, MessageId | null>

/** A thread's pages as one: root and following as the newest page says, replies oldest first. */
export const threadOf = (data: {
  readonly pages: ReadonlyArray<ThreadView>
}): (ThreadView & { readonly hasOlder: boolean }) | undefined => {
  const newest = data.pages[0]
  if (newest === undefined) return undefined
  const seen = new Set<string>()
  const replies: Message[] = []
  for (let page = data.pages.length - 1; page >= 0; page--) {
    for (const message of data.pages[page]?.replies.messages ?? []) {
      if (seen.has(message.id)) continue
      seen.add(message.id)
      replies.push(message)
    }
  }
  return {
    ...newest,
    replies: { ...newest.replies, messages: replies },
    hasOlder: data.pages.at(-1)?.replies.hasOlder ?? false,
  }
}

/** Puts a change into the newest page: a reply sent, following changed. */
export const withNewestPage = (
  data: ThreadPages | undefined,
  change: (view: ThreadView) => ThreadView,
): ThreadPages | undefined => {
  const newest = data?.pages[0]
  if (data === undefined || newest === undefined) return data
  return { ...data, pages: [change(newest), ...data.pages.slice(1)] }
}

export const threadsQuery = queryOptions({
  queryKey: chatKeys.threads,
  queryFn: () => callApi((api) => api.chat.threads()),
})

/** The unread replies across followed threads, for the badge; under `threads`, so it refreshes with it. */
export const unreadThreadRepliesQuery = queryOptions({
  queryKey: [...chatKeys.threads, "unread"] as const,
  queryFn: () => callApi((api) => api.chat.unreadThreadReplies()),
  select: (data) => data.unreadReplies,
})

export const savedQuery = queryOptions({
  queryKey: chatKeys.saved,
  queryFn: () => callApi((api) => api.chat.saved()),
})

/**
 * Held by an open conversation: a connection that could not resume refetches the live keys, and
 * this one answers by loading each run's newest page again. Its first fetch does nothing.
 */
export const windowsSyncQuery = queryOptions({
  queryKey: chatKeys.windows,
  queryFn: ({ client }) => {
    if (client.getQueryState(chatKeys.windows)?.dataUpdatedAt) reloadWindows()
    return Date.now()
  },
  staleTime: Number.POSITIVE_INFINITY,
})
