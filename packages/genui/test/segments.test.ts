import { describe, expect, test } from "bun:test"
import { hasGeneratedBlocks, splitAnswer, type Segment } from "../src/segments.ts"

const PROGRAM = [
  "root = Stack([t, note])",
  't = Table(["Task", "Owner"], [["Fix ``` the \\"fence\\"", "Ana"]])',
  'note = Text("Done ~~~ soon")',
].join("\n")

const ANSWER = ["Before the block.", "", "```openui-lang", PROGRAM, "```", "", "After it."].join(
  "\n",
)

const blocksOf = (segments: ReadonlyArray<Segment>) =>
  segments.flatMap((segment) => (segment.kind === "block" ? [segment] : []))

describe("splitAnswer", () => {
  test("separates prose from generated blocks, in order", () => {
    expect(splitAnswer(ANSWER)).toEqual([
      { kind: "markdown", text: "Before the block.\n" },
      { kind: "block", program: PROGRAM, closed: true },
      { kind: "markdown", text: "\nAfter it." },
    ])
    expect(hasGeneratedBlocks(ANSWER)).toBe(true)
  })

  test("other code blocks stay Markdown, even when they quote a program", () => {
    const quoted = ["````markdown", "```openui-lang", PROGRAM, "```", "````"].join("\n")
    expect(splitAnswer(quoted)).toEqual([{ kind: "markdown", text: quoted }])
    expect(hasGeneratedBlocks(quoted)).toBe(false)
    expect(hasGeneratedBlocks("```js\nconst a = 1\n```")).toBe(false)
  })

  test("a fence left open (a stopped turn) is a block that is not closed", () => {
    const stopped = ["Intro", "~~~openui", 'root = Stack([Text("half'].join("\n")
    expect(blocksOf(splitAnswer(stopped))).toEqual([
      { kind: "block", program: 'root = Stack([Text("half', closed: false },
    ])
  })

  test("streamed in small chunks, no prefix shows a partial fence or a partial closing fence", () => {
    for (const size of [1, 2, 3, 5, 7]) {
      for (let end = 0; end <= ANSWER.length; end += size) {
        const prefix = ANSWER.slice(0, end)
        const segments = splitAnswer(prefix, { streaming: true })
        for (const segment of segments) {
          // Prose never shows the start of the opening or closing fence.
          if (segment.kind === "markdown") expect(segment.text).not.toMatch(/(^|\n) {0,3}`/)
          // A program only ever grows from the program text, never with fence characters at its end.
          else {
            expect(`${PROGRAM}\n`.startsWith(segment.program)).toBe(true)
            expect(segment.closed).toBe(prefix.includes(`${PROGRAM}\n${"```"}\n`))
          }
        }
      }
    }
  })

  test("a chunk ending inside a string keeps the partial line in the program", () => {
    const cut = ANSWER.indexOf("Ana") + 1
    const [, block] = splitAnswer(ANSWER.slice(0, cut), { streaming: true })
    expect(block).toEqual({
      kind: "block",
      program: PROGRAM.slice(0, PROGRAM.indexOf("Ana") + 1),
      closed: false,
    })
  })

  test("once the stream is over, nothing is held back", () => {
    const finished = "Answer\n``"
    expect(splitAnswer(finished, { streaming: true })).toEqual([
      { kind: "markdown", text: "Answer" },
    ])
    expect(splitAnswer(finished)).toEqual([{ kind: "markdown", text: finished }])
  })
})
