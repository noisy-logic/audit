import type { RealtimeFeature } from "../realtime/cache.ts"
import { linkedEntityKeys } from "../realtime/linked.ts"
import { chatKeys } from "./queries.ts"
import { applyMessageChange } from "./open-windows.ts"

/**
 * Channels, messages, threads and what each person has read. Message changes patch the runs the
 * screens hold (`open-windows.ts`): a new message brings the page after the newest one held, a change
 * brings that one message. The lists around them (the channel list's counts, pins, threads,
 * saved) are small and are asked again; a channel's history never is.
 */
export const chatRealtime: RealtimeFeature = {
  events: {
    ChannelChanged: {
      invalidate: (event) => [
        chatKeys.channels,
        chatKeys.browse,
        chatKeys.channel(event.channelId),
        ["chat", "admin"],
        ...linkedEntityKeys(event.channelId),
      ],
    },
    MessageChanged: {
      apply: (_queryClient, event) =>
        void applyMessageChange(
          event.channelId,
          event.kind,
          event.messageId,
          event.threadRootId ?? null,
        ),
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
      invalidate: () => [chatKeys.channels, chatKeys.threads, ["chat", "thread"]],
    },
  },
  liveKeys: [
    chatKeys.channels,
    chatKeys.browse,
    ["chat", "channel"],
    ["chat", "admin"],
    chatKeys.threads,
    ["chat", "thread"],
    chatKeys.saved,
    chatKeys.windows,
  ],
}
