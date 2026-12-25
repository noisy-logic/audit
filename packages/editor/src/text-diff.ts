/**
 * Character diffs for source mode's writes, placed where a person most likely typed: written into
 * a text others edit at the same time, an edit placed elsewhere than it was made moves or splits
 * what they typed next to it.
 */
import { commonSubsequence } from "./lcs.ts"

export interface TextEdit {
  readonly from: number
  readonly to: number
  readonly insert: string
}

/** Half of a character outside the Basic Multilingual Plane: never slid past on its own. */
const isSurrogate = (unit: string | undefined) => unit !== undefined && /[\uD800-\uDFFF]/.test(unit)

/** A whitespace character, or the edge of the text (`undefined`). */
const isBoundary = (char: string | undefined) => char === undefined || /\s/.test(char)

/**
 * `piece` between `before` and `after`: 1 for each of its ends on a word boundary, and a half more
 * when it starts a word (a word typed, then a space, at the start of another), the likelier of two
 * otherwise equal places.
 */
const boundaryScore = (before: string | undefined, piece: string, after: string | undefined) =>
  (isBoundary(before) || isBoundary(piece[0]) ? 1 : 0) +
  (isBoundary(after) || isBoundary(piece.at(-1)) ? 1 : 0) +
  (isBoundary(before) && !isBoundary(piece[0]) ? 0.5 : 0)

/**
 * `edits` (in order, not overlapping, positions in `a`) with each insertion or deletion that could
 * sit in several places giving the same text (typing `ab ` before `ab` reads the same as typing
 * `b a` after its `a`) moved onto word boundaries where it can, staying between its neighbours.
 * Replacements stay where they are.
 */
export const onWordBoundaries = <Edit extends TextEdit>(
  a: string,
  edits: ReadonlyArray<Edit>,
): TextEdit[] =>
  edits.map((edit, index) => {
    const deleted = a.slice(edit.from, edit.to)
    if (edit.insert !== "" && deleted !== "") return edit
    const min = edits[index - 1]?.to ?? 0
    const max = edits[index + 1]?.from ?? a.length
    const length = edit.to - edit.from
    const option = (from: number, piece: string) => ({
      score: boundaryScore(a[from - 1], piece, a[from + length]),
      from,
      piece,
    })
    const original = option(edit.from, edit.insert === "" ? deleted : edit.insert)
    let best = original
    // One to the left: the piece ends with the character before it.
    for (
      let { from, piece } = original;
      from > min && a[from - 1] === piece.at(-1) && !isSurrogate(a[from - 1]);
    ) {
      from--
      piece = a[from]! + piece.slice(0, -1)
      const left = option(from, piece)
      if (left.score > best.score) best = left
    }
    // One to the right: the piece starts with the character after it.
    for (
      let { from, piece } = original;
      from + length < max && a[from + length] === piece[0] && !isSurrogate(a[from + length]);
    ) {
      piece = piece.slice(1) + a[from + length]!
      from++
      const right = option(from, piece)
      if (right.score > best.score) best = right
    }
    return edit.insert === ""
      ? { from: best.from, to: best.from + length, insert: "" }
      : { from: best.from, to: best.from, insert: best.piece }
  })

/**
 * Edits turning `a` into `b`: each run of characters that differs, rather than one replacement
 * from the first difference to the last, so what someone else changed between two of the
 * person's edits is left alone; then `onWordBoundaries`.
 */
export const textEdits = (a: string, b: string): TextEdit[] => {
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let end = 0
  while (
    end < a.length - start &&
    end < b.length - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  ) {
    end++
  }
  const midA = Array.from(a.slice(start, a.length - end))
  const midB = Array.from(b.slice(start, b.length - end))
  if (midA.length === 0 && midB.length === 0) return []
  // Positions count UTF-16 units, as Yjs does; the common subsequence works on code points.
  const offsetA = [start]
  for (const char of midA) offsetA.push(offsetA.at(-1)! + char.length)
  const offsetB = [start]
  for (const char of midB) offsetB.push(offsetB.at(-1)! + char.length)
  const edits: TextEdit[] = []
  let i = 0
  let j = 0
  // Over the size `commonSubsequence` matches, the middle is one replacement.
  for (const [pi, pj] of [...commonSubsequence(midA, midB), [midA.length, midB.length] as const]) {
    if (pi > i || pj > j) {
      edits.push({
        from: offsetA[i]!,
        to: offsetA[pi]!,
        insert: b.slice(offsetB[j]!, offsetB[pj]!),
      })
    }
    i = pi + 1
    j = pj + 1
  }
  return onWordBoundaries(a, edits)
}
