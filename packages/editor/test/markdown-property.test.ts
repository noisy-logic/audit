import { describe, expect, test } from "bun:test"
import * as fc from "fast-check"
import { jsonToMarkdown, markdownToJson } from "../src/markdown.ts"
import { docArb, normalise } from "./arbitraries.ts"

const RUNS = 400
const SEED = 20_261_129

describe("markdown round trip (property)", () => {
  test("lossless: JSON-identical after export and import, Markdown byte-identical on the second pass", () => {
    fc.assert(
      fc.property(docArb({ lossless: true }), (doc) => {
        const markdown = jsonToMarkdown(doc, { mode: "lossless" })
        const back = markdownToJson(markdown)
        expect({ markdown, doc: normalise(back) }).toEqual({ markdown, doc: normalise(doc) })
        expect(jsonToMarkdown(back, { mode: "lossless" })).toBe(markdown)
      }),
      { seed: SEED, numRuns: RUNS },
    )
  }, 60_000)

  test("portable: documents without ids round-trip JSON-identical", () => {
    fc.assert(
      fc.property(docArb({ lossless: false }), (doc) => {
        const markdown = jsonToMarkdown(doc, { mode: "portable" })
        const back = markdownToJson(markdown)
        expect({ markdown, doc: normalise(back) }).toEqual({ markdown, doc: normalise(doc) })
        expect(jsonToMarkdown(back)).toBe(markdown)
      }),
      { seed: SEED, numRuns: RUNS },
    )
  }, 60_000)
})
