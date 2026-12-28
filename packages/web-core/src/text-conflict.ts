/**
 * Saving a text that is saved as a whole (a task's description, a comment, a channel's topic, a
 * doc's property): the save carries the version the editing started from. When the server has a
 * newer one, the text is compared with the one the editing started from:
 * - unchanged (someone changed another field), the save goes again on top of the new version;
 * - already what this person wrote, nothing is left to save;
 * - else someone else changed the text meanwhile: `TextConflict` carries their text and version,
 *   and the person chooses (keep mine, take theirs, or both) without losing what they typed.
 */
import type { RichDoc } from "@audit/domain/tasks/schema"
import { errorKind } from "./errors.ts"

/** The text someone else saved while this one was being edited, and the version it is at. */
export class TextConflict<T> extends Error {
  constructor(
    readonly theirs: T,
    readonly version: number,
  ) {
    super("The text changed elsewhere while it was being edited.")
  }
}

/** What the editing started from: the saved text and its version. */
export interface TextBase<T> {
  readonly value: T
  readonly version: number | undefined
}

export interface SaveTextOptions<T, R> {
  readonly base: TextBase<T>
  readonly mine: T
  readonly same: (a: T, b: T) => boolean
  /** Saves `value` as of `version`; rejects with a conflict when the server has another. */
  readonly send: (value: T, version: number | undefined) => Promise<R>
  /** The text and version the server has now. */
  readonly latest: () => Promise<TextBase<T> & { readonly version: number }>
}

/** Saves `mine` over `base`; throws `TextConflict` when someone else changed the text meanwhile. */
export const saveText = async <T, R>(options: SaveTextOptions<T, R>): Promise<R | undefined> => {
  let version = options.base.version
  // Other fields may keep changing between the reads: a few rounds, then the conflict stands.
  for (let round = 0; round < 3; round++) {
    try {
      return await options.send(options.mine, version)
    } catch (error) {
      if (errorKind(error) !== "conflict") throw error
    }
    const latest = await options.latest()
    if (options.same(latest.value, options.mine)) return undefined
    if (!options.same(latest.value, options.base.value)) {
      throw new TextConflict(latest.value, latest.version)
    }
    version = latest.version
  }
  const latest = await options.latest()
  throw new TextConflict(latest.value, latest.version)
}

/** Whether two rich texts are the same text. */
export const sameDoc = (a: RichDoc | null, b: RichDoc | null): boolean =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

/** Their text, then mine: "keep both". */
export const joinDocs = (theirs: RichDoc | null, mine: RichDoc): RichDoc => {
  const blocks = (doc: RichDoc | null): ReadonlyArray<unknown> =>
    Array.isArray(doc?.["content"]) ? doc["content"] : []
  return { type: "doc", content: [...blocks(theirs), ...blocks(mine)] }
}

/** Their line, then mine: "keep both" for a plain text. */
export const joinLines = (theirs: string, mine: string): string =>
  theirs.trim() === "" ? mine : mine.trim() === "" ? theirs : `${theirs}\n${mine}`
