import type { Node as PmNode } from "@tiptap/pm/model"
import type { Transaction } from "@tiptap/pm/state"

/** A range of a document, `[from, to]`. */
export type Span = readonly [number, number]

/** The textblocks of `doc` between `from` and `to`, with their positions. */
export const textblocksIn = (doc: PmNode, from: number, to: number) => {
  const blocks: Array<{ readonly node: PmNode; readonly pos: number }> = []
  doc.nodesBetween(from, to, (node, pos) => {
    if (node.isTextblock) blocks.push({ node, pos })
    return !node.isTextblock
  })
  return blocks
}

/** Where a transaction changed its document, in the document before it and in the one after it. */
export interface ChangedRanges {
  readonly before: ReadonlyArray<Span>
  readonly after: ReadonlyArray<Span>
}

const positions = (step: object): Span | null => {
  if (
    "from" in step &&
    "to" in step &&
    typeof step.from === "number" &&
    typeof step.to === "number"
  )
    return [step.from, step.to]
  if ("pos" in step && typeof step.pos === "number") return [step.pos, step.pos + 1]
  return null
}

/**
 * Every step's range, mapped to the documents before and after `tr`. Unlike the step maps alone,
 * this counts steps that move nothing (marks, node attributes), so a decoration that depends on a
 * heading's level or a block's attribute is redrawn when they change.
 */
export const changedRanges = (tr: Transaction): ChangedRanges => {
  const before: Span[] = []
  const after: Span[] = []
  tr.steps.forEach((step, index) => {
    const own: Span[] = []
    tr.mapping.maps[index]?.forEach((from, to) => own.push([from, to]))
    const range = positions(step)
    if (range !== null) own.push(range)
    if (own.length === 0) return
    const forward = tr.mapping.slice(index)
    const back = tr.mapping.slice(0, index).invert()
    for (const [from, to] of own) {
      after.push([forward.map(from, -1), forward.map(to, 1)])
      before.push([back.map(from, -1), back.map(to, 1)])
    }
  })
  return { before, after }
}
