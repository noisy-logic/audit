import { describe, expect, test } from "bun:test"
import { hitTexts } from "./search.ts"

const shown = (parts: ReadonlyArray<{ text: string; mark: boolean }>) =>
  parts.map((part) => (part.mark ? `[${part.text}]` : part.text)).join("")

describe("hitTexts", () => {
  test.each([
    ["the whole title", "Plan <mark>retry</mark> policy", "Plan [retry] policy", ""],
    ["a piece of the title", "<mark>retry</mark>", "Plan [retry] policy", ""],
    ["nothing", "", "Plan retry policy", ""],
    [
      "words of the text",
      "we <mark>retry</mark> it &amp; wait",
      "Plan retry policy",
      "we [retry] it & wait",
    ],
  ])("an excerpt holding %s", (_, snippet, title, excerpt) => {
    const texts = hitTexts("Plan retry policy", snippet)
    expect([shown(texts.title), shown(texts.excerpt)]).toEqual([title, excerpt])
  })

  test("words with signs of their own are marked as they stand", () => {
    expect(shown(hitTexts("Why C++ (again)", "Why <mark>C++</mark> (again)").title)).toBe(
      "Why [C++] (again)",
    )
  })
})
