import { useSyncExternalStore } from "react"

/** What the polite live region says now; a counter makes the same text announce again. */
interface Announcement {
  readonly text: string
  readonly id: number
}

let current: Announcement = { text: "", id: 0 }
const listeners = new Set<() => void>()

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/**
 * Says `text` to screen readers through the shell's one polite live region (`LiveAnnouncer`):
 * status that has no visible focus change, such as "3 selected", "Task added", a new filter count
 * or the page a navigation landed on. Calling it again with the same text announces it again.
 */
export const announce = (text: string): void => {
  current = { text, id: current.id + 1 }
  for (const listener of listeners) listener()
}

/** The latest announcement, for the live region. */
export const useAnnouncement = (): Announcement =>
  useSyncExternalStore(
    subscribe,
    () => current,
    () => current,
  )
