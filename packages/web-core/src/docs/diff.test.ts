import { describe, expect, test } from "bun:test"
import { contentLines, diffLines, markWords } from "./diff.ts"

const text = (value: string, marks?: ReadonlyArray<unknown>) => ({
  type: "text",
  text: value,
  marks,
})
const paragraph = (...content: ReadonlyArray<unknown>) => ({ type: "paragraph", content })
const item = (value: string) => ({ type: "listItem", content: [paragraph(text(value))] })

describe("contentLines", () => {
  test("each list item is its own line, so one changed item does not mark the whole list", () => {
    const before = {
      type: "doc",
      content: [{ type: "bulletList", content: [item("Web"), item("API")] }],
    }
    const after = {
      type: "doc",
      content: [{ type: "bulletList", content: [item("Web"), item("API and deploys")] }],
    }
    expect(diffLines(contentLines(before), contentLines(after))).toEqual([
      { kind: "same", text: "- Web" },
      { kind: "removed", text: "- API" },
      { kind: "added", text: "- API and deploys" },
    ])
  })

  test("a link keeps its text", () => {
    const doc = {
      type: "doc",
      content: [
        paragraph(
          text("See "),
          text("the guide", [{ type: "link", attrs: { href: "https://example.com" } }]),
        ),
      ],
    }
    expect(contentLines(doc)).toEqual(["See [the guide](https://example.com)"])
  })

  test("blank lines and empty paragraphs are not lines of their own", () => {
    const doc = {
      type: "doc",
      content: [paragraph(text("One")), paragraph(), paragraph(text("Two")), paragraph()],
    }
    expect(contentLines(doc)).toEqual(["One", "Two"])
  })
})

describe("markWords", () => {
  test("words added to a line are marked alone, the rest of the line kept", () => {
    const before = ["The release ships on Friday."]
    const after = ["The release ships with the new search on Friday."]
    expect(markWords(diffLines(before, after))).toEqual([
      {
        kind: "changed",
        parts: [
          { kind: "same", text: "The release ships " },
          { kind: "added", text: "with the new search " },
          { kind: "same", text: "on Friday." },
        ],
      },
    ])
  })

  test("a line rewritten from scratch stays removed and added", () => {
    const lines = diffLines(["Old plan for the launch"], ["Something else entirely now"])
    expect(markWords(lines)).toEqual(lines)
  })
})
