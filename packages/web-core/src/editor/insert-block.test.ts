import "../../../test/dom.ts"
import { expect, test } from "bun:test"
import { Editor } from "@tiptap/core"
import { extensions } from "@audit/editor/extensions"
import { insertBlock } from "./insert-block.ts"

test("a block put in place of a trigger leaves the caret below it, so typing keeps it", () => {
  const editor = new Editor({
    element: document.createElement("div"),
    extensions,
    content: "<p>Intro</p><p>![[</p>",
  })
  const start = editor.state.doc.child(0).nodeSize + 1
  // The caret is where the trigger was typed.
  editor.commands.setTextSelection(start + 3)
  insertBlock(
    editor,
    { from: start, to: start + 3 },
    {
      type: "embed",
      attrs: { targetType: "doc", targetId: "d1", anchor: null, title: "Plan" },
    },
  )
  editor.commands.insertContent("typed on")
  const types = editor.state.doc.content.content.map((node) => node.type.name)
  expect(types.slice(0, 3)).toEqual(["paragraph", "embed", "paragraph"])
  expect(editor.state.doc.child(2).textContent).toBe("typed on")
  editor.destroy()
})
