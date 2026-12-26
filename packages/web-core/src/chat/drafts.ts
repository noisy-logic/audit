import type { RichDoc } from "@audit/domain/tasks/schema"
import { draftPrefix, onPersonChange } from "../person-storage.ts"
import { createStore, type Readable } from "../store.ts"

/**
 * Unsent composer text, kept per channel (`channel:<id>`) and per thread (`thread:<rootId>`) in
 * this browser only, under the signed-in person (see `person-storage.ts`). A draft survives
 * switching channels and reloading; sending clears it, and so does signing out.
 */
const version = createStore(0)

/** Changes whenever a draft is started or cleared; read `hasDraft` again then. */
export const draftsVersion: Readable<number> = version

const bump = () => version.set(version.get() + 1)

// Another person's drafts: every channel's marker may change.
onPersonChange(bump)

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
    bump()
  } catch {
    // Storage unavailable (private mode or full): the draft simply is not kept.
  }
}

/** Whether the channel has an unsent draft. */
export const hasDraft = (channelId: string): boolean => {
  try {
    return localStorage.getItem(`${draftPrefix()}channel:${channelId}`) !== null
  } catch {
    return false
  }
}
