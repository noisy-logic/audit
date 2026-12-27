/** Requests to the component's routes, their errors and the query cache keys. */
import type { InfiniteData, QueryClient } from "@tanstack/query-core"
import type { MailHost } from "./host.ts"
import type {
  Account,
  Draft,
  Folder,
  Message,
  MessageSummary,
  Page,
  Thread,
  ThreadSummary,
} from "./types.ts"

/** A refused request: `status` 0 and `code` "network" when the server could not be reached. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly field?: string,
  ) {
    super(message)
  }
}

interface ErrorBody {
  readonly error?: { readonly code?: string; readonly message?: string; readonly field?: string }
}

export const request = async <T>(host: MailHost, path: string, init?: RequestInit): Promise<T> => {
  let response: Response
  try {
    response = await host.fetch(path, init)
  } catch {
    throw new ApiError(0, "network", "")
  }
  if (response.status === 204) return undefined as T
  const body = (await response.json().catch(() => null)) as (T & ErrorBody) | null
  if (!response.ok) {
    const error = body?.error
    throw new ApiError(
      response.status,
      error?.code ?? `http_${response.status}`,
      error?.message ?? "",
      error?.field,
    )
  }
  return body as T
}

export const send = <T>(
  host: MailHost,
  method: "POST" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
): Promise<T> =>
  request<T>(host, path, {
    method,
    ...(body === undefined
      ? {}
      : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  })

export const keys = {
  all: ["mail"] as const,
  accounts: ["mail", "accounts"] as const,
  folders: (accountId: string) => ["mail", "folders", accountId] as const,
  lists: ["mail", "list"] as const,
  list: (source: ListSource) => ["mail", "list", source] as const,
  message: (id: string, images: boolean) => ["mail", "message", id, images] as const,
  messages: ["mail", "message"] as const,
  thread: (id: string) => ["mail", "thread", id] as const,
  threads: ["mail", "thread"] as const,
  drafts: ["mail", "drafts"] as const,
  draft: (id: string) => ["mail", "draft", id] as const,
  contacts: (text: string) => ["mail", "contacts", text] as const,
  unread: ["mail", "unread"] as const,
}

/** What a list shows: a folder's conversations or messages, every inbox, or search results. */
export type ListSource =
  | { readonly kind: "folder"; readonly folderId: string; readonly threads: boolean }
  | { readonly kind: "inboxes" }
  | { readonly kind: "search"; readonly text: string; readonly accountId: string | null }

/** One row of a list: a conversation or a single message. */
export interface ListRow {
  /** Thread id in conversation lists, message id otherwise. */
  readonly key: string
  readonly message: MessageSummary
  readonly thread: ThreadSummary | null
}

export const rowOfThread = (thread: ThreadSummary): ListRow => ({
  key: thread.threadId,
  message: thread.latest,
  thread,
})

export const rowOfMessage = (message: MessageSummary): ListRow => ({
  key: message.id,
  message,
  thread: null,
})

const listPath = (source: ListSource, cursor: string | null): string => {
  const query = new URLSearchParams()
  if (cursor !== null) query.set("cursor", cursor)
  switch (source.kind) {
    case "folder":
      return `/folders/${source.folderId}/${source.threads ? "threads" : "messages"}?${query}`
    case "inboxes":
      query.set("role", "inbox")
      return `/threads?${query}`
    case "search":
      query.set("q", source.text)
      if (source.accountId !== null) query.set("accountId", source.accountId)
      return `/search?${query}`
  }
}

interface ListAnswer {
  readonly threads?: ReadonlyArray<ThreadSummary>
  readonly messages?: ReadonlyArray<MessageSummary>
  readonly nextCursor: string | null
}

export const fetchList = async (
  host: MailHost,
  source: ListSource,
  cursor: string | null,
): Promise<Page<ListRow>> => {
  const answer = await request<ListAnswer>(host, listPath(source, cursor))
  return {
    items: answer.threads?.map(rowOfThread) ?? answer.messages?.map(rowOfMessage) ?? [],
    nextCursor: answer.nextCursor,
  }
}

export type ListData = InfiniteData<Page<ListRow>, string | null>

/**
 * The queries Mail's pages run, as options for the interface's query hooks: a list (paged by
 * cursor), the accounts, folders, a message, a conversation, the drafts.
 */
export const listQuery = (host: MailHost, source: ListSource | null) => ({
  queryKey: keys.list(source ?? { kind: "inboxes" }),
  queryFn: ({ pageParam }: { readonly pageParam: string | null }) =>
    fetchList(host, source!, pageParam),
  initialPageParam: null as string | null,
  getNextPageParam: (last: Page<ListRow>) => last.nextCursor,
  enabled: source !== null && (source.kind !== "search" || source.text.trim() !== ""),
})

export interface Limits {
  readonly attachmentBytes: number
  readonly recipients: number
  readonly undoMs: number
}

export interface AccountsAnswer {
  readonly accounts: ReadonlyArray<Account>
  readonly limits: Limits
}

export const accountsQuery = (host: MailHost) => ({
  queryKey: keys.accounts,
  queryFn: () => request<AccountsAnswer>(host, "/accounts"),
})

export const foldersQuery = (host: MailHost, accountId: string) => ({
  queryKey: keys.folders(accountId),
  queryFn: async () =>
    (await request<{ folders: ReadonlyArray<Folder> }>(host, `/accounts/${accountId}/folders`))
      .folders,
  // No account yet (the first visit): nothing to ask for.
  enabled: accountId !== "",
})

export const messageQuery = (host: MailHost, id: string, images: boolean) => ({
  queryKey: keys.message(id, images),
  queryFn: async () =>
    (await request<{ message: Message }>(host, `/messages/${id}${images ? "?images=allow" : ""}`))
      .message,
})

export const threadQuery = (host: MailHost, id: string) => ({
  queryKey: keys.thread(id),
  queryFn: () => request<Thread>(host, `/threads/${id}`),
  // A single message open in the reader has no conversation to load.
  enabled: id !== "",
})

export const draftsQuery = (host: MailHost) => ({
  queryKey: keys.drafts,
  queryFn: async () => (await request<{ drafts: ReadonlyArray<Draft> }>(host, "/drafts")).drafts,
})

export const draftQuery = (host: MailHost, id: string) => ({
  queryKey: keys.draft(id),
  queryFn: async () => (await request<{ draft: Draft }>(host, `/drafts/${id}`)).draft,
})

export const unreadCount = async (host: MailHost): Promise<number> =>
  (await request<{ count: number }>(host, "/unread")).count

/** Unread mail in every inbox, for the badge and "All inboxes". */
export const unreadQuery = (host: MailHost) => ({
  queryKey: keys.unread,
  queryFn: () => unreadCount(host),
})

/** Someone mail was exchanged with, suggested in a recipient field. */
export interface Contact {
  readonly name: string
  readonly address: string
}

/** Suggestions for what is typed in a recipient field (debounce `text` first). */
export const contactsQuery = (host: MailHost, text: string) => ({
  queryKey: keys.contacts(text),
  queryFn: async () =>
    (
      await request<{ contacts: ReadonlyArray<Contact> }>(
        host,
        `/contacts?q=${encodeURIComponent(text)}&limit=8`,
      )
    ).contacts,
  enabled: text.length > 0,
  staleTime: 60_000,
})

/** Every cached list, with a function applied to each of its rows (`null` drops the row). */
export const updateLists = (
  client: QueryClient,
  update: (row: ListRow) => ListRow | null,
): void => {
  client.setQueriesData<ListData>({ queryKey: keys.lists }, (data) =>
    data === undefined
      ? data
      : {
          ...data,
          pages: data.pages.map((page) => ({
            ...page,
            items: page.items.flatMap((row) => {
              const next = update(row)
              return next === null ? [] : [next]
            }),
          })),
        },
  )
}
