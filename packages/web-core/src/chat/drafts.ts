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

/** Whether a draft is kept under `key`: `channel:<id>`, `task:<id>:description`, … */
export const hasDraft = (key: string): boolean => {
  try {
    return localStorage.getItem(draftPrefix() + key) !== null
  } catch {
    return false
  }
}

/**
 * The saved text and version a draft of a saved text (a description, a comment) started from,
 * kept beside it: a draft restored later is saved against what it was written over, so a change
 * made meanwhile elsewhere is offered beside it rather than overwritten.
 */
export const readDraftBase = (
  key: string,
): { readonly value: RichDoc | null; readonly version: number | undefined } | undefined => {
  try {
    const raw = localStorage.getItem(`${draftPrefix()}${key}:base`)
    return raw === null ? undefined : JSON.parse(raw)
  } catch {
    return undefined
  }
}

/** Keeps (or with `null` forgets) what the draft under `key` started from. */
export const writeDraftBase = (
  key: string,
  base: { readonly value: RichDoc | null; readonly version: number | undefined } | null,
): void => {
  try {
    if (base === null) localStorage.removeItem(`${draftPrefix()}${key}:base`)
    else localStorage.setItem(`${draftPrefix()}${key}:base`, JSON.stringify(base))
  } catch {
    // Storage unavailable: the draft is not kept either.
  }
}
