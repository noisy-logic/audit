import { useSyncExternalStore } from "react"
import type { RichDoc } from "@audit/domain/tasks/schema"
import { draftPrefix, onPersonChange } from "../../lib/person-storage.ts"

/**
 * Unsent composer text, kept per channel (`channel:<id>`) and per thread (`thread:<rootId>`) in
 * this browser only, under the signed-in person (see `person-storage.ts`). A draft survives
 * switching channels and reloading; sending clears it, and so does signing out.
 */
const listeners = new Set<() => void>()
let version = 0

const emit = () => {
  version += 1
  for (const listener of listeners) listener()
}

// Another person's drafts: every channel's marker may change.
onPersonChange(emit)

export const readDraft = (key: string): RichDoc | undefined => {
  try {
    const raw = localStorage.getItem(draftPrefix() + key)
    return raw === null ? undefined : (JSON.parse(raw) as RichDoc)
  } catch {
    return undefined
  }
}

/** Stores `doc` under `key`; `null` (or a blank doc, decided by the caller) removes it. */
export const writeDraft = (key: string, doc: RichDoc | null): void => {
  try {
    const had = localStorage.getItem(draftPrefix() + key) !== null
    if (doc === null) {
      if (!had) return
      localStorage.removeItem(draftPrefix() + key)
    } else {
      localStorage.setItem(draftPrefix() + key, JSON.stringify(doc))
      if (had) return
    }
    // Only a draft appearing or disappearing changes what the channel list shows.
    emit()
  } catch {
    // Storage unavailable (private mode or full): the draft simply is not kept.
  }
}

const hasDraft = (key: string): boolean => {
  try {
    return localStorage.getItem(draftPrefix() + key) !== null
  } catch {
    return false
  }
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Whether the channel has an unsent draft; re-renders when one is started or cleared. */
export const useHasDraft = (channelId: string): boolean => {
  useSyncExternalStore(subscribe, () => version)
  return hasDraft(`channel:${channelId}`)
}
