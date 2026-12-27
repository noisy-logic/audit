import { describe, expect, test } from "bun:test"
import { addTyped, recipientKey, type RecipientFieldState } from "../../src/web/recipients.ts"

const ana = { name: "Ana", address: "ana@example.org" }
const anabel = { name: "Anabel", address: "anabel@example.org" }

const field = (change: Partial<RecipientFieldState>): RecipientFieldState => ({
  value: [],
  pending: "",
  showList: false,
  suggestions: [],
  active: 0,
  moved: false,
  ...change,
})

describe("a recipient field", () => {
  test("adds each typed address once and leaves what does not parse to fix", () => {
    expect(
      addTyped([{ address: "Ana@example.org" }], "ana@example.org, Bo <bo@example.org>; nope"),
    ).toEqual({
      value: [{ address: "Ana@example.org" }, { name: "Bo", address: "bo@example.org" }],
      pending: "nope",
    })
  })

  test("Enter keeps a complete typed address over a suggestion until the highlight moved", () => {
    const typed = field({
      pending: "anabel@example.org",
      showList: true,
      suggestions: [ana, anabel],
    })
    expect(recipientKey("Enter", typed)).toEqual({ kind: "choose", contact: anabel })
    expect(recipientKey("Enter", { ...typed, moved: true })).toEqual({
      kind: "choose",
      contact: ana,
    })
  })

  test("a comma never picks a suggestion, and Tab commits without stopping the focus move", () => {
    const partial = field({ pending: "an", showList: true, suggestions: [ana] })
    expect(recipientKey(",", partial)).toEqual({ kind: "commit", prevent: true })
    expect(recipientKey("Tab", field({ pending: "x@example.org" }))).toEqual({
      kind: "commit",
      prevent: false,
    })
  })

  test("Backspace in an empty field removes the last address", () => {
    expect(recipientKey("Backspace", field({ value: [ana] }))).toEqual({ kind: "removeLast" })
    expect(recipientKey("Backspace", field({ value: [ana], pending: "a" }))).toBeNull()
  })
})
