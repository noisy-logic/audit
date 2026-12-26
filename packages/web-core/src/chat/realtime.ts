import type { RealtimeFeature } from "../realtime/cache.ts"
import { linkedEntityKeys } from "../realtime/linked.ts"
import { chatKeys, messageChangeKeys } from "./queries.ts"

/** Channels, messages, threads and what each person has read. */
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
    MessageChanged: { invalidate: (event) => messageChangeKeys(event.channelId) },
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
  ],
}
