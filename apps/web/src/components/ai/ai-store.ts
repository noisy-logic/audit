import { useEffect, useSyncExternalStore } from "react"
import type { EntityId } from "@audit/domain/ids"
import { onPersonChange } from "@audit/web-core/person-storage"

interface AssistantState {
  readonly open: boolean
  /** Item the current page is about; pages register it with `useAiPageContext`. */
  readonly pageContext: EntityId | null
  /**
   * Text for the panel the next time it shows: placed in the composer (for example "break down"),
   * or with `send`, sent at once as the person's message (a generated block's question).
   */
  readonly prompt: { readonly text: string; readonly key: number; readonly send: boolean } | null
}

/** Whether the docked panel was open, so it stays open across reloads from 1024 px. */
const OPEN_KEY = "audit.assistant.open"

/** The width from which the assistant is a side panel next to the page instead of a sheet. */
export const DOCKED_QUERY = "(min-width: 1024px)"

const rememberedOpen = (): boolean => {
  try {
    return (
      typeof window !== "undefined" &&
      window.matchMedia(DOCKED_QUERY).matches &&
      window.localStorage.getItem(OPEN_KEY) === "1"
    )
  } catch {
    return false
  }
}

let state: AssistantState = { open: rememberedOpen(), pageContext: null, prompt: null }
let owner: object | null = null
const listeners = new Set<() => void>()

const update = (next: Partial<AssistantState>) => {
  state = { ...state, ...next }
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

const snapshot = () => state

// Another person signed in: the previous person's pending prompt is not theirs to send.
onPersonChange(() => update({ pageContext: null, prompt: null }))

/** Opens or closes the assistant panel; the choice is remembered for the docked panel. */
export const setAssistantOpen = (open: boolean) => {
  try {
    window.localStorage.setItem(OPEN_KEY, open ? "1" : "0")
  } catch {
    // Storage may be unavailable (private mode); the panel still opens and closes.
  }
  update({ open })
}

/** Opens the panel and prefills its composer with `text`. */
export const openAssistantWith = (text: string) => {
  setAssistantOpen(true)
  update({ prompt: { text, key: Date.now(), send: false } })
}

/**
 * Opens the panel and sends `text` as the person's message in a new conversation. Only ever called
 * from a click, so the message is theirs and visible before anything answers it.
 */
export const askAssistant = (text: string) => {
  setAssistantOpen(true)
  update({ prompt: { text, key: Date.now(), send: true } })
}

/** Reads the assistant panel state; re-renders on change. */
export const useAssistantState = (): AssistantState =>
  useSyncExternalStore(subscribe, snapshot, snapshot)

export const consumePrompt = () => update({ prompt: null })

/**
 * Tells the assistant which item the current page shows. Cleared again when the page unmounts,
 * unless another page has registered since.
 */
export const useAiPageContext = (entityId: EntityId | null) => {
  useEffect(() => {
    if (entityId === null) return
    const token = {}
    owner = token
    update({ pageContext: entityId })
    return () => {
      if (owner !== token) return
      owner = null
      update({ pageContext: null })
    }
  }, [entityId])
}

const docked = () => window.matchMedia(DOCKED_QUERY)

/** True from 1024 px, where the assistant docks beside the page. */
export const useAssistantDocked = (): boolean =>
  useSyncExternalStore(
    (listener) => {
      const query = docked()
      query.addEventListener("change", listener)
      return () => query.removeEventListener("change", listener)
    },
    () => docked().matches,
    () => false,
  )
