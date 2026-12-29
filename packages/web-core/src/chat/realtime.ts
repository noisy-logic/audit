import type { QueryClient } from "@tanstack/query-core"
import type { RealtimeFeature } from "../realtime/cache.ts"
import { linkedEntityKeys } from "../realtime/linked.ts"
import { chatKeys } from "./queries.ts"
import { applyMessageChange } from "./open-windows.ts"

/** The least time between two asks for the Chat entry's count. */
const UNREAD_COUNT_GAP_MS = 1000
let unreadCountWait: ReturnType<typeof setTimeout> | undefined
let unreadCountAgain = false

/**
 * Asks for the Chat entry's count again, at most once a second: at once, then once more at the
 * end of the second when something changed meanwhile. Only a count on screen is asked for; in
 * chat the badge reads the channel list instead.
 */
const refreshUnreadCount = (queryClient: QueryClient) => {
  if (unreadCountWait !== undefined) {
    unreadCountAgain = true
    return
  }
  void queryClient.invalidateQueries({ queryKey: chatKeys.unreadCount })
  unreadCountWait = setTimeout(() => {
    unreadCountWait = undefined
    if (!unreadCountAgain) return
    unreadCountAgain = false
    refreshUnreadCount(queryClient)
  }, UNREAD_COUNT_GAP_MS)
}

/**
 * Channels, messages, threads and what each person has read. Message changes patch the runs the
 * screens hold (`open-windows.ts`): a new message brings the page after the newest one held, a change
 * brings that one message. The lists around them (the channel list's counts, pins, threads,
 * saved) are small and are asked again; a channel's history never is.
 */
export const chatRealtime: RealtimeFeature = {
  events: {
    ChannelChanged: {
      apply: refreshUnreadCount,
      invalidate: (event) => [
        chatKeys.channels,
        chatKeys.browse,
        chatKeys.channel(event.channelId),
        ["chat", "admin"],
        ...linkedEntityKeys(event.channelId),
      ],
    },
    MessageChanged: {
      apply: (queryClient, event) => {
        void applyMessageChange(
          event.channelId,
          event.kind,
          event.messageId,
          event.threadRootId ?? null,
        )
        if (event.kind === "created" || event.kind === "deleted" || event.kind === "purged")
          refreshUnreadCount(queryClient)
      },
      invalidate: (event) => {
        const root = event.threadRootId ?? null
        const threads =
          root === null
            ? [chatKeys.thread(event.messageId), chatKeys.threads]
            : [chatKeys.thread(root), chatKeys.threads]
        switch (event.kind) {
          case "created":
            return [chatKeys.channels]
          case "thread_reply":
            return [chatKeys.channels, ...threads]
          case "pinned":
          case "unpinned":
            return [chatKeys.channel(event.channelId), chatKeys.pins(event.channelId), ...threads]
          case "purged":
            return [chatKeys.channels, chatKeys.pins(event.channelId), chatKeys.saved, ...threads]
          default:
            return [chatKeys.pins(event.channelId), chatKeys.saved, ...threads]
        }
      },
    },
    ReadStateChanged: {
      apply: refreshUnreadCount,
      invalidate: () => [chatKeys.channels, chatKeys.threads, ["chat", "thread"]],
    },
  },
  liveKeys: [
    chatKeys.channels,
    chatKeys.unreadCount,
    chatKeys.browse,
    ["chat", "channel"],
    ["chat", "admin"],
    chatKeys.threads,
    ["chat", "thread"],
    chatKeys.saved,
    chatKeys.windows,
  ],
}
