/**
 * The runs of messages open now, and what a live change does to them. Apart from `window.ts`, which
 * makes them, so the shell, which hears every change, does not carry the code of a conversation.
 */
import type { ChannelId, MessageId } from "@audit/domain/ids"
import type { ChannelWindow } from "./window.ts"

export const WINDOW_PAGE = 50

export interface LiveHooks {
  readonly created: () => Promise<void>
  readonly changed: (messageId: MessageId) => Promise<void>
  readonly reload: () => Promise<void>
}

export const windows = new Map<string, ChannelWindow & LiveHooks>()

export type MessageChangeKind =
  | "created"
  | "edited"
  | "deleted"
  | "pinned"
  | "unpinned"
  | "reaction_changed"
  | "thread_reply"
  | "purged"

/**
 * Patches the runs of `channelId` after a live change: one page of new messages, or one message.
 * Settles once every run is patched.
 */
export const applyMessageChange = (
  channelId: ChannelId,
  kind: MessageChangeKind,
  messageId: MessageId,
  threadRootId: MessageId | null,
): Promise<unknown> => {
  const patches: Array<Promise<unknown>> = []
  for (const window of windows.values()) {
    if (window.channelId !== channelId || window.get().status !== "ready") continue
    if (kind === "created") patches.push(window.created())
    else if (kind === "purged") patches.push(window.reload())
    // A reply changes its root's count and last reply; an edit or a reaction in a thread does not.
    else if (kind === "thread_reply") {
      if (threadRootId !== null) patches.push(window.changed(threadRootId))
    } else if (threadRootId === null) patches.push(window.changed(messageId))
  }
  return Promise.all(patches)
}

/** Forgets every run: the person signed out, or the connection could not resume. */
export const reloadWindows = (): void => {
  for (const window of windows.values()) if (window.get().status === "ready") void window.reload()
}
