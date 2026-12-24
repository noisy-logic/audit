import "../../../test/dom.ts"
import { expect, test } from "bun:test"
import { Editor } from "@tiptap/core"
import StarterKit from "@tiptap/starter-kit"
import { focusEditor } from "./focus-editor.ts"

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
