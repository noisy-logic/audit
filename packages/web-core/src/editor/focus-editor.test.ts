import "../../../test/dom.ts"
import { expect, test } from "bun:test"
import { Editor } from "@tiptap/core"
import StarterKit from "@tiptap/starter-kit"
import { extensions } from "@audit/editor/extensions"
import { focusEditor, focusEnd } from "./focus-editor.ts"

test("a read-only editor takes focus as a whole, so keys still reach the note", () => {
  const element = document.createElement("div")
  document.body.append(element)
  const editor = new Editor({ element, extensions: [StarterKit], content: "<p>Read me</p>" })
  editor.setEditable(false)
  focusEditor(editor)
  expect(document.activeElement).toBe(editor.view.dom)
  editor.destroy()
  element.remove()
})

test("going to the end of a note that ends in an embed gives a new line, so typing keeps the embed", () => {
  const element = document.createElement("div")
  document.body.append(element)
  const editor = new Editor({
    element,
    extensions,
    content: {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Intro" }] },
        {
          type: "embed",
          attrs: { targetType: "doc", targetId: "d1", anchor: null, title: "Plan" },
        },
      ],
    },
  })
  focusEnd(editor)
  editor.commands.insertContent("typed on")
  expect(editor.state.doc.content.content.map((node) => node.type.name)).toEqual([
    "paragraph",
    "embed",
    "paragraph",
  ])
  expect(editor.state.doc.lastChild?.textContent).toBe("typed on")
  editor.destroy()
  element.remove()
})
