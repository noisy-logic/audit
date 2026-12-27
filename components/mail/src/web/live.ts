/** Live updates from the server, view preferences and the narrow-screen switch. */
import type { QueryClient } from "@tanstack/query-core"
import { keys } from "./api.ts"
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

/** Refetches what the server says changed; returns the unsubscribe. The events carry ids only. */
export const watchMail = (host: MailHost, client: QueryClient, t: Translate): (() => void) => {
  const stops = [
    host.onRealtime("mail.accounts", () => {
      void client.invalidateQueries({ queryKey: keys.accounts })
      void client.invalidateQueries({ queryKey: ["mail", "folders"] })
      void client.invalidateQueries({ queryKey: keys.lists })
      void client.invalidateQueries({ queryKey: keys.unread })
    }),
    host.onRealtime("mail.folders", (data) => {
      const event = data as FoldersEvent
      void client.invalidateQueries({ queryKey: keys.folders(event.accountId) })
      void client.invalidateQueries({ queryKey: keys.lists })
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
