/**
 * Message actions as the page applies them: at once in every cached list and message, then on the
 * server. A refused request puts the cached state back and says so; archive, move, delete and spam
 * offer an undo that moves the messages back where they were.
 */
import type { QueryClient, QueryKey } from "@tanstack/query-core"
import { ApiError, keys, type ListRow, request, send, updateLists } from "./api.ts"
import type { MailHost } from "./host.ts"
import type { Translate } from "./i18n.ts"
import type { Folder, Message, MessageAction, Thread } from "./types.ts"

const MOVES: Readonly<Record<MessageAction, boolean>> = {
  read: false,
  unread: false,
  star: false,
  unstar: false,
  archive: true,
  move: true,
  delete: true,
  spam: true,
  not_spam: true,
}

export interface ActInput {
  readonly action: MessageAction
  /** Rows of a list; a conversation acts on its messages (see `idsOf`). */
  readonly rows?: ReadonlyArray<ListRow>
  /** Messages outside a list (the reading pane). */
  readonly messages?: ReadonlyArray<{ readonly id: string; readonly folderId: string }>
  readonly folderId?: string
  /** No success message, as when opening a message marks it read. */
  readonly quiet?: boolean
}

interface Target {
  readonly id: string
  /** Where it was, for undo. */
  readonly folderId: string
  readonly accountId: string | null
}

/** `act` applies a message action at once in the cache, then on the server. */
export const mailActions = (host: MailHost, client: QueryClient, t: Translate) => {
  /** The messages a conversation row stands for: moves take those in the row's folder. */
  const targetsOf = async (input: ActInput): Promise<ReadonlyArray<Target>> => {
    const targets: Array<Target> = (input.messages ?? []).map((message) => ({
      id: message.id,
      folderId: message.folderId,
      accountId: null,
    }))
    for (const row of input.rows ?? []) {
      if (row.thread === null || row.thread.messageCount === 1) {
        targets.push({
          id: row.message.id,
          folderId: row.message.folderId,
          accountId: row.message.accountId,
        })
        continue
      }
      const thread = await client.fetchQuery({
        queryKey: keys.thread(row.key),
        queryFn: () => request<Thread>(host, `/threads/${row.key}`),
        staleTime: 10_000,
      })
      const inFolder = thread.messages.filter(
        (message) => message.folderId === row.message.folderId,
      )
      const chosen =
        input.action === "star"
          ? [row.message]
          : input.action === "unstar"
            ? thread.messages.filter((message) => message.flagged)
            : MOVES[input.action]
              ? inFolder
              : thread.messages
      for (const message of chosen)
        targets.push({
          id: message.id,
          folderId: message.folderId,
          accountId: message.accountId,
        })
    }
    return targets
  }

  const applyLocally = (input: ActInput) => {
    const ids = new Set([
      ...(input.rows ?? []).map((row) => row.message.id),
      ...(input.messages ?? []).map((message) => message.id),
    ])
    const rowKeys = new Set((input.rows ?? []).map((row) => row.key))
    const touches = (row: ListRow) => rowKeys.has(row.key) || ids.has(row.message.id)
    const flag = (message: {
      seen: boolean
      flagged: boolean
    }): { seen: boolean; flagged: boolean } => {
      switch (input.action) {
        case "read":
          return { ...message, seen: true }
        case "unread":
          return { ...message, seen: false }
        case "star":
          return { ...message, flagged: true }
        case "unstar":
          return { ...message, flagged: false }
        default:
          return message
      }
    }
    updateLists(client, (row) => {
      if (!touches(row)) return row
      if (MOVES[input.action]) return null
      const message = { ...row.message, ...flag(row.message) }
      const thread =
        row.thread === null
          ? null
          : {
              ...row.thread,
              latest: message,
              unreadCount:
                input.action === "read"
                  ? 0
                  : input.action === "unread"
                    ? Math.max(1, row.thread.unreadCount)
                    : row.thread.unreadCount,
              flagged:
                input.action === "star"
                  ? true
                  : input.action === "unstar"
                    ? false
                    : row.thread.flagged,
            }
      return { ...row, message, thread }
    })
    client.setQueriesData<Message>({ queryKey: keys.messages }, (message) =>
      message === undefined || !ids.has(message.id) ? message : { ...message, ...flag(message) },
    )
    // Read and unread of a conversation row reach all its messages; the rest only those named.
    const wholeThread = input.action === "read" || input.action === "unread"
    client.setQueriesData<Thread>({ queryKey: keys.threads }, (thread) =>
      thread === undefined
        ? thread
        : {
            ...thread,
            messages: thread.messages.map((message) =>
              ids.has(message.id) || (wholeThread && rowKeys.has(thread.threadId))
                ? { ...message, ...flag(message) }
                : message,
            ),
          },
    )
  }

  const act = async (input: ActInput): Promise<boolean> => {
    const snapshot: Array<[QueryKey, unknown]> = [
      ...client.getQueriesData({ queryKey: keys.lists }),
      ...client.getQueriesData({ queryKey: keys.messages }),
      ...client.getQueriesData({ queryKey: keys.threads }),
    ]
    // Before anything is awaited, so the page changes on the same frame. A list still on its first
    // load is left to finish: cancelled, it would stay empty.
    void client.cancelQueries({
      queryKey: keys.lists,
      predicate: (query) => query.state.data !== undefined,
    })
    applyLocally(input)
    const restore = () => {
      for (const [key, data] of snapshot) client.setQueryData(key, data)
    }
    let targets: ReadonlyArray<Target>
    try {
      targets = await targetsOf(input)
      if (targets.length === 0) return true
      const answer = await send<{ applied: number; markedOnly?: number }>(
        host,
        "POST",
        "/messages/actions",
        {
          messageIds: targets.map((target) => target.id),
          action: input.action,
          ...(input.folderId === undefined ? {} : { folderId: input.folderId }),
        },
      )
      if ((answer.markedOnly ?? 0) > 0)
        host.toast.success(t("markedOnly", { count: answer.markedOnly ?? 0 }))
    } catch (error) {
      restore()
      host.toast.error(
        error instanceof ApiError && error.code === "network"
          ? t("actionOffline")
          : t("actionRefused", {
              reason: error instanceof ApiError && error.message !== "" ? error.message : "",
            }),
      )
      return false
    } finally {
      void client.invalidateQueries({ queryKey: ["mail", "folders"] })
      void client.invalidateQueries({ queryKey: keys.unread })
    }
    if (input.quiet === true) return true
    const undoable = MOVES[input.action] && !fromTrash(client, targets, input.action)
    const message = t(`done_${input.action}`, { count: targets.length })
    if (!undoable) {
      host.toast.success(message)
      return true
    }
    host.toast.success(message, {
      label: t("undo"),
      run: () => {
        const byFolder = Map.groupBy(targets, (target) => target.folderId)
        void Promise.all(
          [...byFolder].map(([folderId, group]) =>
            send(host, "POST", "/messages/actions", {
              messageIds: group.map((target) => target.id),
              action: "move",
              folderId,
            }),
          ),
        ).then(
          () => {
            void client.invalidateQueries({ queryKey: keys.lists })
            void client.invalidateQueries({ queryKey: ["mail", "folders"] })
            host.toast.success(t("undone"))
          },
          () => host.toast.error(t("undoFailed")),
        )
      },
    })
    return true
  }

  return act
}

/** A delete from Trash is for good: there is nothing to move back. */
const fromTrash = (
  client: QueryClient,
  targets: ReadonlyArray<Target>,
  action: MessageAction,
): boolean => {
  if (action !== "delete") return false
  const folders = client
    .getQueriesData<ReadonlyArray<Folder>>({ queryKey: ["mail", "folders"] })
    .flatMap(([, data]) => data ?? [])
  return targets.some(
    (target) => folders.find((folder) => folder.id === target.folderId)?.role === "trash",
  )
}
