import { describe, expect, test } from "bun:test"
import { ChangeSet, Text } from "@codemirror/state"
import * as fc from "fast-check"
import * as Y from "yjs"
import type { JsonNode } from "../src/json.ts"
import { fromSource, ydocNode } from "../src/source.ts"
import { SourceSync } from "../src/source-sync.ts"
import { FIELD, jsonToYdoc, ydocToJson } from "../src/ydoc.ts"
import { blockIdArb, docArb, inlinesArb, normalise } from "./arbitraries.ts"

const SEED = 20_261_225
const RUNS = 150
const TARGET = "Edit me"

/**
 * Tables the shared generator leaves out: ids on every cell's paragraph, column alignment, a
 * header column, a cell spanning two rows and column widths, stored with or without the default
 * attributes (a doc imported from Markdown has none; one made in the editor has them all).
 */
const tableArb: fc.Arbitrary<JsonNode> = fc
  .record({
    width: fc.integer({ min: 1, max: 3 }),
    height: fc.integer({ min: 1, max: 3 }),
    aligns: fc.array(fc.constantFrom(null, "left", "center", "right"), {
      minLength: 3,
      maxLength: 3,
    }),
    headerColumn: fc.boolean(),
    rowspan: fc.boolean(),
    widths: fc.boolean(),
    defaults: fc.boolean(),
    id: blockIdArb,
    cells: fc.array(fc.tuple(inlinesArb({ lossless: true }, 2), blockIdArb), {
      minLength: 9,
      maxLength: 9,
    }),
  })
  .map(({ width, height, aligns, headerColumn, rowspan, widths, defaults, id, cells }) => {
    const spans = rowspan && height > 1
    return {
      type: "table",
      ...(id === null ? {} : { attrs: { id } }),
      content: Array.from({ length: height }, (_row, row) => ({
        type: "tableRow",
        // The cell spanning the first two rows takes the place of the second row's first cell.
        content: Array.from({ length: width }, (_, column) => column)
          .filter((column) => !(spans && row === 1 && column === 0))
          .map((column) => {
            const [content, paragraphId] = cells[row * 3 + column]!
            const align = aligns[column] ?? null
            const span = spans && row === 0 && column === 0 ? 2 : 1
            const colwidth = widths ? [100 + column] : null
            const attrs = defaults
              ? { colspan: 1, rowspan: span, colwidth, align }
              : {
                  ...(span === 1 ? {} : { rowspan: span }),
                  ...(colwidth === null ? {} : { colwidth }),
                  ...(align === null ? {} : { align }),
                }
            return {
              type: row === 0 || (headerColumn && column === 0) ? "tableHeader" : "tableCell",
              ...(Object.keys(attrs).length > 0 ? { attrs } : {}),
              content: [
                {
                  type: "paragraph",
                  ...(paragraphId === null ? {} : { attrs: { id: paragraphId } }),
                  ...(content.length > 0 ? { content } : {}),
                },
              ],
            }
          }),
      })),
    }
  })

/**
 * A doc of every block the editor knows (the shared generator's, plus `tableArb`'s tables), with
 * the paragraph source mode edits, `TARGET`, somewhere among its blocks.
 */
const sourceDocArb = fc
  .tuple(docArb({ lossless: true }), fc.array(tableArb, { maxLength: 2 }), fc.nat(), fc.nat())
  .map(([doc, tables, tableAt, targetAt]) => {
    const all = doc.content ?? []
    const footnotes = all.at(-1)?.type === "footnotes" ? all.slice(-1) : []
    const blocks = all.slice(0, all.length - footnotes.length)
    for (const table of tables) blocks.splice(tableAt % (blocks.length + 1), 0, table)
    const target = {
      type: "paragraph",
      attrs: { id: "edit00" },
      content: [{ type: "text", text: TARGET }],
    }
    blocks.splice(targetAt % (blocks.length + 1), 0, target)
    return { type: "doc", content: [...blocks, ...footnotes] }
  })
  .filter((doc) => {
    try {
      normalise(doc)
      return true
    } catch {
      return false
    }
  })

/** What the other person does before each of the person's edits. */
type Remote =
  | { readonly kind: "none" }
  | { readonly kind: "type"; readonly block: number; readonly text: number }
  | { readonly kind: "insert"; readonly at: number }

const remoteArb: fc.Arbitrary<Remote> = fc.oneof(
  fc.constant<Remote>({ kind: "none" }),
  fc.record({ kind: fc.constant("type" as const), block: fc.nat(), text: fc.nat() }),
  fc.record({ kind: fc.constant("insert" as const), at: fc.nat() }),
)

const stepArb = fc.record({
  remote: remoteArb,
  // Text that keeps the paragraph a paragraph, with syntax in it.
  word: fc.constantFrom("x", "new ", "**b** ", "| c ", "#tag ", "$x$ ", "[[Doc]] "),
  atEnd: fc.boolean(),
})

/** Every `Y.XmlText` inside an element, in document order. */
const textsOf = (element: Y.XmlElement): Y.XmlText[] =>
  element
    .toArray()
    .flatMap((child) =>
      child instanceof Y.XmlText ? [child] : child instanceof Y.XmlElement ? textsOf(child) : [],
    )

const blocks = (ydoc: Y.Doc) => ydoc.getXmlFragment(FIELD).toArray() as Y.XmlElement[]

const isTarget = (element: Y.XmlElement) => element.getAttribute("id") === "edit00"

describe("source mode never changes a block it did not edit (property)", () => {
  test("every other block keeps its Yjs node and its content, with or without someone else editing", () => {
    fc.assert(
      fc.property(
        sourceDocArb,
        fc.boolean(),
        fc.array(stepArb, { minLength: 1, maxLength: 4 }),
        (doc, together, steps) => {
          const ours = jsonToYdoc(doc)
          // Another root, as a doc's other shared state: source mode only writes the body.
          ours.getMap("meta").set("properties", "kept")
          const theirs = new Y.Doc()
          if (together) {
            Y.applyUpdate(theirs, Y.encodeStateAsUpdate(ours))
            ours.on("update", (update: Uint8Array, origin: unknown) => {
              if (origin !== "remote") Y.applyUpdate(theirs, update, "remote")
            })
            theirs.on("update", (update: Uint8Array, origin: unknown) => {
              if (origin !== "remote") Y.applyUpdate(ours, update, "remote")
            })
          }
          // Comment anchors on the other blocks: relative positions at the start of their text.
          const anchors = blocks(ours)
            .filter((element) => !isTarget(element))
            .flatMap((element) => textsOf(element).slice(0, 1))
            .map((text) => ({ text, at: Y.createRelativePositionFromTypeIndex(text, 0) }))

          let clock = 0
          let view = Text.empty
          const sync = new SourceSync({
            ydoc: ours,
            now: () => clock,
            debounceMs: 1e9,
            view: {
              text: () => view.toString(),
              applyRemote: (changes) => {
                view = changes.apply(view)
              },
            },
          })
          view = Text.of(sync.text.split("\n"))
          for (const step of steps) {
            const remote = step.remote
            if (together && remote.kind === "type") {
              const others = blocks(theirs).filter(
                (element) => !isTarget(element) && textsOf(element).length > 0,
              )
              const element = others[remote.block % Math.max(others.length, 1)]
              if (element !== undefined) {
                const texts = textsOf(element)
                const text = texts[remote.text % texts.length]!
                // At the end, so the anchors at the start stay where they are.
                text.insert(text.length, "R")
              }
            } else if (together && remote.kind === "insert") {
              const fragment = theirs.getXmlFragment(FIELD)
              const elements = blocks(theirs)
              // Before the footnotes, which stay last.
              const last =
                elements.at(-1)?.nodeName === "footnotes" ? elements.length - 1 : elements.length
              const paragraph = new Y.XmlElement("paragraph")
              paragraph.insert(0, [new Y.XmlText("Theirs")])
              fragment.insert(remote.at % (last + 1), [paragraph])
            }
            const before = blocks(ours)
            const json = ydocToJson(ours).content ?? []

            const source = view.toString()
            const line = source.indexOf(TARGET)
            const at = step.atEnd ? source.indexOf(" ^edit00", line) : line
            const changes = ChangeSet.of({ from: at, insert: step.word }, view.length)
            view = changes.apply(view)
            sync.local(changes)
            clock += 10_000
            expect(sync.flush()).toBe("applied")
            // Flushing again, with nothing new, writes nothing.
            expect(sync.flush()).toBe("unchanged")

            const after = blocks(ours)
            const afterJson = ydocToJson(ours).content ?? []
            expect(after.length).toBe(before.length)
            after.forEach((element, index) => {
              expect(element).toBe(before[index]!)
              if (!isTarget(element)) expect(afterJson[index]).toEqual(json[index]!)
            })
            // The text says what the doc holds (in the person's way of writing it).
            expect(fromSource(view.toString()).toJSON()).toEqual(ydocNode(ours).toJSON())
            if (together) expect(ydocToJson(theirs)).toEqual(ydocToJson(ours))
          }
          sync.destroy()
          for (const { text, at } of anchors) {
            const position = Y.createAbsolutePositionFromRelativePosition(at, ours)
            expect(position?.type).toBe(text)
            expect(position?.index).toBe(0)
          }
          expect(ours.getMap("meta").get("properties")).toBe("kept")
        },
      ),
      { seed: SEED, numRuns: RUNS },
    )
  }, 120_000)
})
