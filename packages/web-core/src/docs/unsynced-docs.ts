/**
 * Docs whose edits only this tab holds: the server has not confirmed them and the connection is
 * down or still handshaking (`live-docs.ts` keeps the docs themselves). Nothing is written to disk,
 * so a private doc leaves no copy on a shared device: closing or reloading the tab loses those
 * edits, so the browser asks first. Kept apart from the live docs so the shell (sign-out) reads it
 * without loading the editor's libraries.
 */

/** Each held doc's title, for the status bar. */
const held = new Map<string, string>()
const listeners = new Set<() => void>()
const discarders = new Set<() => void>()

const warn = (event: BeforeUnloadEvent) => {
  if (held.size === 0) return
  event.preventDefault()
  // Older browsers ask only when a return value is set.
  event.returnValue = ""
}

const emit = () => {
  for (const listener of listeners) listener()
}

/** Records that `docId` has edits only this tab holds (`title`), or no longer has (`null`). */
export const setUnsynced = (docId: string, title: string | null): void => {
  const before = held.size
  const previous = held.get(docId)
  if (title === null) held.delete(docId)
  else held.set(docId, title)
  if (previous === (title ?? undefined)) return
  if (before === 0 && held.size > 0) window.addEventListener("beforeunload", warn)
  if (before > 0 && held.size === 0) window.removeEventListener("beforeunload", warn)
  emit()
}

/** How many docs have edits only this tab holds. */
export const unsyncedDocCount = (): number => held.size

/** The docs with edits only this tab holds, as one value that changes only when they do. */
export const unsyncedSnapshot = (): string => [...held].join("\n")

/** Titles of the docs other than `docId` with edits only this tab holds, for the status bar. */
export const otherUnsyncedTitles = (docId: string | null): ReadonlyArray<string> =>
  [...held].flatMap(([id, title]) => (id === docId ? [] : [title]))

/** Re-runs `listener` whenever the docs with edits only this tab holds change. */
export const subscribeUnsynced = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Runs `discard` when the person discards the held edits (`live-docs.ts` drops its kept docs). */
export const onDiscardUnsynced = (discard: () => void): void => {
  discarders.add(discard)
}

/** Lets the tab go without asking: the person chose to discard those edits (signing out). */
export const discardUnsynced = (): void => {
  for (const discard of discarders) discard()
  held.clear()
  window.removeEventListener("beforeunload", warn)
  emit()
}
