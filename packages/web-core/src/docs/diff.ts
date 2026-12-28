/** Line diff for version comparison. Pure, so it can be tested without a DOM. */
import { jsonToMarkdown } from "@audit/editor/markdown"
import { isJsonNode } from "@audit/editor/json"

export type DiffLine =
  | { readonly kind: "same"; readonly text: string }
  | { readonly kind: "removed"; readonly text: string }
  | { readonly kind: "added"; readonly text: string }

/**
 * A version's text as the lines of its Markdown: each list item, quote line and code line on its
 * own, links with their text. Blank lines and empty paragraphs (which the Markdown keeps as
 * `<p></p>`) are left out: they are spacing, never a change to show.
 */
export const contentLines = (content: unknown): ReadonlyArray<string> =>
  isJsonNode(content)
    ? jsonToMarkdown(content)
        .split("\n")
        .filter((line) => line.trim() !== "" && line !== "<p></p>")
    : []

/** Longest-common-subsequence diff of two lists of strings (lines, or the words of a line). */
const diffList = (before: ReadonlyArray<string>, after: ReadonlyArray<string>): DiffLine[] => {
  const rows = before.length + 1
  const cols = after.length + 1
  const table: number[][] = Array.from({ length: rows }, () => Array<number>(cols).fill(0))
  for (let i = before.length - 1; i >= 0; i--) {
    for (let j = after.length - 1; j >= 0; j--) {
      table[i]![j] =
        before[i] === after[j]
          ? table[i + 1]![j + 1]! + 1
          : Math.max(table[i + 1]![j]!, table[i]![j + 1]!)
    }
  }
  const result: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < before.length && j < after.length) {
    if (before[i] === after[j]) {
      result.push({ kind: "same", text: before[i]! })
      i++
      j++
    } else if (table[i + 1]![j]! >= table[i]![j + 1]!) {
      result.push({ kind: "removed", text: before[i]! })
      i++
    } else {
      result.push({ kind: "added", text: after[j]! })
      j++
    }
  }
  for (; i < before.length; i++) result.push({ kind: "removed", text: before[i]! })
  for (; j < after.length; j++) result.push({ kind: "added", text: after[j]! })
  return result
}

/** Longest-common-subsequence diff of two line lists. */
export const diffLines = (
  before: ReadonlyArray<string>,
  after: ReadonlyArray<string>,
): ReadonlyArray<DiffLine> => diffList(before, after)

/** A part of a changed line: words kept, removed or added, with the spaces after them. */
export type DiffPart = DiffLine

/** A line of the changes: kept, removed, added, or changed with its words marked. */
export type DiffRow =
  | DiffLine
  | { readonly kind: "changed"; readonly parts: ReadonlyArray<DiffPart> }

/** Words with the spaces after them, so the parts join back into the line. */
const words = (line: string) => line.match(/\S+\s*|\s+/g) ?? []

/**
 * The line diff with each removed line that has an added one in its place, and shares at least
 * half its words with it, read as one changed line whose words are marked: four words added to a
 * paragraph show as those four words, not as the paragraph struck out and written again. Words
 * of one kind in a row make one part.
 */
export const markWords = (lines: ReadonlyArray<DiffLine>): ReadonlyArray<DiffRow> => {
  const rows: DiffRow[] = []
  let index = 0
  while (index < lines.length) {
    const removed: DiffLine[] = []
    while (lines[index]?.kind === "removed") removed.push(lines[index++]!)
    const added: DiffLine[] = []
    while (lines[index]?.kind === "added") added.push(lines[index++]!)
    if (removed.length === 0 && added.length === 0) {
      rows.push(lines[index++]!)
      continue
    }
    const paired = Math.min(removed.length, added.length)
    for (let at = 0; at < paired; at++) {
      const before = words(removed[at]!.text)
      const after = words(added[at]!.text)
      const steps = diffList(
        before.map((word) => word.trimEnd()),
        after.map((word) => word.trimEnd()),
      )
      const kept = steps.filter((step) => step.kind === "same").length
      if (kept * 2 < Math.max(before.length, after.length)) {
        rows.push(removed[at]!, added[at]!)
        continue
      }
      // Each word comes back with its own spaces, from the line it is read in.
      let b = 0
      let a = 0
      const parts: DiffPart[] = []
      for (const step of steps) {
        const text = step.kind === "removed" ? before[b++]! : after[a++]!
        if (step.kind === "same") b++
        const last = parts.at(-1)
        if (last?.kind === step.kind)
          parts[parts.length - 1] = { kind: step.kind, text: last.text + text }
        else parts.push({ kind: step.kind, text })
      }
      rows.push({ kind: "changed", parts })
    }
    rows.push(...removed.slice(paired), ...added.slice(paired))
  }
  return rows
}
