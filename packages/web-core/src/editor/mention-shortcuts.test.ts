import "../../test/dom.ts"
import { describe, expect, test } from "bun:test"
import { Editor } from "@tiptap/core"
import { extensions as shared } from "@audit/editor/extensions"
import type { JsonNode } from "@audit/editor/json"
import { typeInto } from "../../test/editor.ts"
import { internalLink, MentionShortcuts } from "./mention-shortcuts.ts"

const typed = (text: string) => {
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: [...shared, MentionShortcuts],
  })
  typeInto(editor, text)
  const json = editor.getJSON() as JsonNode
  editor.destroy()
  return json.content?.[0]?.content ?? []
}

const task = (title: string) => ({
  type: "wikilink",
  attrs: expect.objectContaining({ targetType: "task", targetId: null, title }),
})

describe("refs typed in running text", () => {
  test("engineering#34 and #34 become task links once a space or punctuation follows", () => {
    expect(typed("See engineering#34, then (#7) ")).toEqual([
      { type: "text", text: "See " },
      task("engineering#34"),
      { type: "text", text: ", then (" },
      task("#7"),
      { type: "text", text: ") " },
    ])
  })

  test("GitHub's refs, refs inside words and numbers that go on stay text", () => {
    for (const text of ["owner/repo#34 ", "a.b#3 ", "#12a ", "#012 "]) {
      expect(typed(text)).toEqual([{ type: "text", text }])
    }
  })
})

describe("pasted app addresses", () => {
  const origin = "https://audit.test"

  test("a task's address is its ref; docs and channels are chips; others nothing", () => {
    expect(internalLink(`${origin}/p/Engineering/t/34`, origin)).toEqual({
      _tag: "task",
      ref: "engineering#34",
    })
    expect(internalLink("/p/engineering/docs/d1", origin)).toEqual({
      _tag: "entity",
      type: "doc",
      id: "d1",
    })
    expect(internalLink("https://elsewhere.test/p/engineering/t/34", origin)).toBeNull()
    expect(internalLink(`${origin}/p/engineering/t/0`, origin)).toBeNull()
  })
})
