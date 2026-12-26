/** Live updates from the server, view preferences and the narrow-screen switch. */
import { useHost } from "@audit/component-sdk/web"
import { useQueryClient } from "@tanstack/react-query"
import { useEffect, useSyncExternalStore } from "react"
import { keys } from "./api.ts"
import { useT } from "./i18n.ts"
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

/** Refetches what the server says changed. The events carry ids only. */
export const useMailRealtime = (): void => {
  const host = useHost()
  const client = useQueryClient()
  const { t } = useT()
  useEffect(() => {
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
  }, [client, host, t])
}

export interface ViewPreferences {
  /** Conversations, or one row per message. */
  readonly threads: boolean
  readonly density: "comfortable" | "compact"
  /** Where a message opens: beside the list, or in its place. */
  readonly pane: "right" | "off"
}

const STORAGE_KEY = "audit.mail.view"
const DEFAULTS: ViewPreferences = { threads: true, density: "comfortable", pane: "right" }
const listeners = new Set<() => void>()
let cached: ViewPreferences | null = null

const readPreferences = (): ViewPreferences => {
  if (cached !== null) return cached
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") as Partial<ViewPreferences>
    cached = {
      threads: typeof stored.threads === "boolean" ? stored.threads : DEFAULTS.threads,
      density: stored.density === "compact" ? "compact" : "comfortable",
      pane: stored.pane === "off" ? "off" : "right",
    }
  } catch {
    cached = DEFAULTS
  }
  return cached
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const usePreferences = (): readonly [
  ViewPreferences,
  (change: Partial<ViewPreferences>) => void,
] => {
  const preferences = useSyncExternalStore(subscribe, readPreferences, () => DEFAULTS)
  const update = (change: Partial<ViewPreferences>) => {
    cached = { ...readPreferences(), ...change }
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(cached))
    } catch {
      // Private browsing: the choice lasts for this page.
    }
    for (const listener of listeners) listener()
  }
  return [preferences, update]
}

const NARROW = "(max-width: 767px)"

/** Below 768 px the page shows one pane at a time. */
export const useNarrow = (): boolean =>
  useSyncExternalStore(
    (listener) => {
      const query = matchMedia(NARROW)
      query.addEventListener("change", listener)
      return () => query.removeEventListener("change", listener)
    },
    () => matchMedia(NARROW).matches,
    () => false,
  )
