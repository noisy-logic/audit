/** Live updates from the server, view preferences and the narrow-screen switch. */
import type { QueryClient } from "@tanstack/query-core"
import { fetchList, keys, type ListData, type ListSource } from "./api.ts"
import type { MailHost } from "./host.ts"
import type { Translate } from "./i18n.ts"
import type { MessageAction } from "./types.ts"

interface FoldersEvent {
  readonly accountId: string
  readonly folderIds: ReadonlyArray<string>
  /** An action the server refused; the page's change was undone on the server's word. */
  readonly refused?: { readonly action: MessageAction; readonly messageIds: ReadonlyArray<string> }
}

interface DraftsEvent {
  readonly accountId: string
  readonly draftId: string
}

/**
 * Brings every cached list up to date from its newest page alone: that page is replaced, and the
 * rows it now holds leave the older pages. A list scrolled through thousands of rows is not
 * fetched again page by page for each new message. A list of one page is simply fetched again.
 */
export const refreshLists = async (host: MailHost, client: QueryClient): Promise<void> => {
  await Promise.all(
    client
      .getQueryCache()
      .findAll({ queryKey: keys.lists })
      .map(async (query) => {
        const data = query.state.data as ListData | undefined
        if (data === undefined || data.pages.length <= 1) {
          await client.invalidateQueries({ queryKey: query.queryKey, exact: true })
          return
        }
        const source = query.queryKey[2] as ListSource
        const first = await fetchList(host, source, null).catch(() => null)
        if (first === null) return
        const fresh = new Set(first.items.map((row) => row.key))
        client.setQueryData<ListData>(query.queryKey, (current) =>
          current === undefined
            ? current
            : {
                pageParams: current.pageParams,
                pages: current.pages.map((page, index) =>
                  // The next page still starts where the old first page ended.
                  index === 0
                    ? { items: first.items, nextCursor: page.nextCursor }
                    : { ...page, items: page.items.filter((row) => !fresh.has(row.key)) },
                ),
              },
        )
      }),
  )
}

/** Refetches what the server says changed; returns the unsubscribe. The events carry ids only. */
export const watchMail = (host: MailHost, client: QueryClient, t: Translate): (() => void) => {
  const stops = [
    host.onRealtime("mail.accounts", () => {
      void client.invalidateQueries({ queryKey: keys.accounts })
      void client.invalidateQueries({ queryKey: ["mail", "folders"] })
      void refreshLists(host, client)
      void client.invalidateQueries({ queryKey: keys.unread })
    }),
    host.onRealtime("mail.folders", (data) => {
      const event = data as FoldersEvent
      void client.invalidateQueries({ queryKey: keys.folders(event.accountId) })
      void refreshLists(host, client)
      void client.invalidateQueries({ queryKey: keys.threads })
      void client.invalidateQueries({ queryKey: keys.messages })
      void client.invalidateQueries({ queryKey: keys.unread })
      if (event.refused !== undefined && event.refused.messageIds.length > 0) {
        host.toast.error(
          t(`refused_${event.refused.action}`, { count: event.refused.messageIds.length }),
        )
      }
    }),
    host.onRealtime("mail.drafts", (data) => {
      const event = data as DraftsEvent
      void client.invalidateQueries({ queryKey: keys.drafts })
      void client.invalidateQueries({ queryKey: keys.draft(event.draftId) })
    }),
  ]
  return () => {
    for (const stop of stops) stop()
  }
}

export interface ViewPreferences {
  /** Conversations, or one row per message. */
  readonly threads: boolean
  readonly density: "comfortable" | "compact"
  /** Where a message opens: beside the list, or in its place. */
  readonly pane: "right" | "off"
}

const STORAGE_KEY = "audit.mail.view"
export const DEFAULT_PREFERENCES: ViewPreferences = {
  threads: true,
  density: "comfortable",
  pane: "right",
}
const listeners = new Set<() => void>()
let cached: ViewPreferences | null = null

/** The reader's view preferences, kept in this browser. */
export const preferences = {
  get: (): ViewPreferences => {
    if (cached !== null) return cached
    try {
      const stored = JSON.parse(
        localStorage.getItem(STORAGE_KEY) ?? "{}",
      ) as Partial<ViewPreferences>
      cached = {
        threads: typeof stored.threads === "boolean" ? stored.threads : DEFAULT_PREFERENCES.threads,
        density: stored.density === "compact" ? "compact" : "comfortable",
        pane: stored.pane === "off" ? "off" : "right",
      }
    } catch {
      cached = DEFAULT_PREFERENCES
    }
    return cached
  },
  update: (change: Partial<ViewPreferences>): void => {
    cached = { ...preferences.get(), ...change }
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(cached))
    } catch {
      // Private browsing: the choice lasts for this page.
    }
    for (const listener of listeners) listener()
  },
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
}

/** Below 768 px the page shows one pane at a time. */
export const NARROW_QUERY = "(max-width: 767px)"
