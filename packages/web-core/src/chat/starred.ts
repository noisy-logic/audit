/**
 * Conversations the person starred: listed first in Chat, on this browser, under their name
 * (see `person-storage.ts`). The server keeps no stars; they are a reading order, not shared state.
 */
import { onPersonChange, personKey } from "../person-storage.ts"
import { createStore, type Readable } from "../store.ts"

const readStars = (): ReadonlyArray<string> => {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(personKey("audit.chatStars")) ?? "[]")
    return Array.isArray(parsed) ? parsed.filter((id) => typeof id === "string") : []
  } catch {
    return []
  }
}

const stars = createStore<ReadonlyArray<string>>(readStars())
onPersonChange(() => stars.set(readStars()))

/** Ids of the starred conversations, in the order they were starred. */
export const starredChannels: Readable<ReadonlyArray<string>> = stars

export const setStarred = (channelId: string, starred: boolean): void => {
  const current = stars.get()
  if (current.includes(channelId) === starred) return
  const next = starred ? [...current, channelId] : current.filter((id) => id !== channelId)
  stars.set(next)
  try {
    localStorage.setItem(personKey("audit.chatStars"), JSON.stringify(next))
  } catch {
    // Storage disabled or full: the star lasts for this page only.
  }
}
