/**
 * Docs whose edits this tab holds and the server has not confirmed while the connection is down.
 * They live only in the tab's memory (nothing is written to disk, so a private doc leaves no copy on
 * a shared device): closing or reloading the tab loses them, so the browser asks first. An edit
 * waiting for its confirmation while connected is on its way and does not count, so a quick reload
 * while online never asks.
 */
const unsynced = new Set<string>()

const warn = (event: BeforeUnloadEvent) => {
  if (unsynced.size === 0) return
  event.preventDefault()
  // Older browsers ask only when a return value is set.
  event.returnValue = ""
}

/** Records whether `docId` has edits only this tab holds. */
export const setUnsynced = (docId: string, held: boolean): void => {
  const before = unsynced.size
  if (held) unsynced.add(docId)
  else unsynced.delete(docId)
  if (before === 0 && unsynced.size > 0) window.addEventListener("beforeunload", warn)
  if (before > 0 && unsynced.size === 0) window.removeEventListener("beforeunload", warn)
}

/** How many docs have edits only this tab holds. */
export const unsyncedDocCount = (): number => unsynced.size

/** Lets the tab go without asking: the person chose to discard those edits (signing out). */
export const discardUnsynced = (): void => {
  unsynced.clear()
  window.removeEventListener("beforeunload", warn)
}
