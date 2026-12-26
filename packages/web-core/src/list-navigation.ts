/**
 * Keyboard movement in lists, trees and tables: which row a key goes to, the range Shift extends
 * a selection over, and type-to-find.
 */

/**
 * The row `key` moves to from `index` in a list of `length` rows: the arrows step, Home and End
 * jump to either end. `undefined` for any other key, or for a step past either end.
 */
export const stepRow = (key: string, index: number, length: number): number | undefined => {
  const next =
    key === "ArrowDown"
      ? index + 1
      : key === "ArrowUp"
        ? index - 1
        : key === "Home"
          ? 0
          : key === "End"
            ? length - 1
            : undefined
  return next === undefined || next < 0 || next >= length ? undefined : next
}

/**
 * The ids a Shift move selects: every row between the selection's anchor and `to`, both included.
 * Without an anchor among `ids` the range starts at `from`, which becomes the anchor.
 */
export const rangeFrom = <Id>(
  ids: ReadonlyArray<Id>,
  anchor: Id | null,
  from: number,
  to: number,
): { readonly anchor: Id | null; readonly selected: ReadonlyArray<Id> } => {
  const start = anchor === null ? -1 : ids.indexOf(anchor)
  const origin = start < 0 ? from : start
  const [low, high] = origin < to ? [origin, to] : [to, origin]
  return {
    anchor: start < 0 ? (ids[from] ?? null) : anchor,
    selected: ids.slice(low, high + 1),
  }
}

/** How long a pause in typing starts a new search. */
export const TYPEAHEAD_MS = 600

/**
 * Type-to-find over a list of names: one letter, or the same letter again and again, moves on to
 * the next name starting with it; more letters refine the current match. Keeps what was typed
 * between keys; `reset` when another key ends it.
 */
export const createTypeahead = () => {
  let typed = { text: "", at: 0 }
  return {
    reset: () => {
      typed = { text: "", at: 0 }
    },
    /** Whether `at` comes after a pause, so the key starts a new search. */
    fresh: (at: number) => at - typed.at > TYPEAHEAD_MS,
    /**
     * The index of the row `key` (typed at `at`) finds among `names` (lower-cased), searching
     * from `index` and wrapping round; `undefined` when none matches.
     */
    find: (
      key: string,
      at: number,
      names: ReadonlyArray<string>,
      index: number,
    ): number | undefined => {
      const text = at - typed.at > TYPEAHEAD_MS ? key : typed.text + key
      typed = { text, at }
      const repeat = [...text].every((char) => char === key)
      const needle = (repeat ? key : text).toLocaleLowerCase()
      const from = repeat ? index + 1 : index
      const after = names.slice(from).findIndex((name) => name.startsWith(needle))
      if (after !== -1) return from + after
      const before = names.slice(0, from).findIndex((name) => name.startsWith(needle))
      return before === -1 ? undefined : before
    },
  }
}
