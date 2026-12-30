/**
 * What every chat part reads: the person, the conversation list, a channel's run of messages as a
 * signal, uploads, and the action context entity menus run in.
 */
import type { ChannelSummary } from "@audit/domain/chat/schema"
import type { ChannelId, EntityId } from "@audit/domain/ids"
import type { ActionContext } from "@audit/web-core/actions/run"
import { channelsQuery, chatKeys } from "@audit/web-core/chat/queries"
import type { ChannelWindow } from "@audit/web-core/chat/window"
import { sessionQuery } from "@audit/web-core/queries"
import { uploadFile } from "@audit/web-core/upload"
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/solid-query"
import { useNavigate } from "@tanstack/solid-router"
import { createContext, useContext, type Accessor } from "solid-js"
import { fromStore } from "../lib/reactive.ts"

/**
 * Whether chat has room for the list beside a conversation; without it, `/chat` is the list. Here
 * rather than in the layout, so the pages that read it do not import the layout.
 */
export const RoomContext = createContext<Accessor<boolean>>(() => true)
export const useChatRoom = () => useContext(RoomContext)

export const useMe = () => {
  const session = useQuery(() => sessionQuery)
  return () => session.data ?? undefined
}

export const useChannels = () => useQuery(() => channelsQuery)

/** The run of messages as a signal that changes with each patch. */
export const useWindow = (window: ChannelWindow) => fromStore(window)

export const uploadTo = (channelId: string) => (file: File) =>
  uploadFile(file, channelId as unknown as EntityId)

/** The context entity actions run in: the cache, and navigation through the router. */
export const useActionContext = (): ActionContext => {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  return { queryClient, navigate: (href) => void navigate({ href }) }
}

/** Marks the channel read in the list at once; the server's answer follows by realtime. */
export const markReadLocally = (
  queryClient: QueryClient,
  channelId: ChannelId,
  messageId: string,
): void => {
  queryClient.setQueryData<ReadonlyArray<ChannelSummary>>(chatKeys.channels, (list) =>
    list?.map((channel) =>
      channel.id === channelId
        ? { ...channel, unread: 0, mentions: 0, lastReadMessageId: messageId as never }
        : channel,
    ),
  )
}

let toWriteIn: string | undefined

/** The channel just made: its message field takes the focus once it is drawn, and no other's. */
export const writeOnOpen = (channelId: string) => {
  toWriteIn = channelId
}

/** Whether `channelId` was opened to be written in; asked once. */
export const openedToWrite = (channelId: string): boolean => {
  const wanted = toWriteIn === channelId
  if (wanted) toWriteIn = undefined
  return wanted
}
