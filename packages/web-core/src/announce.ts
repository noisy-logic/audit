import { createStore, type Readable } from "./store.ts"

/** What the polite live region says now; a counter makes the same text announce again. */
export interface Announcement {
  readonly text: string
  readonly id: number
}

const current = createStore<Announcement>({ text: "", id: 0 })

/** The latest announcement, for the live region. */
export const announcement: Readable<Announcement> = current

/**
 * Says `text` to screen readers through the shell's one polite live region (`LiveAnnouncer`):
 * status that has no visible focus change, such as "3 selected", "Task added", a new filter count
 * or the page a navigation landed on. Calling it again with the same text announces it again.
 */
export const announce = (text: string): void => {
  current.set({ text, id: current.get().id + 1 })
}
