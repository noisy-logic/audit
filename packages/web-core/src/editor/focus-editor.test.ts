import "../../test/dom.ts"
import { expect, test } from "bun:test"
import { Editor } from "@tiptap/core"
import StarterKit from "@tiptap/starter-kit"
import { extensions } from "@audit/editor/extensions"
import { focusEditor, focusEnd, focusNow } from "./focus-editor.ts"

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

test("the editor has the focus and the caret at once, so the next letter is not typed elsewhere", () => {
  const element = document.createElement("div")
  const title = document.createElement("input")
  document.body.append(title, element)
  const editor = new Editor({ element, extensions: [StarterKit], content: "<p>Text</p>" })
  title.focus()
  focusNow(editor, "end")
  expect(document.activeElement).toBe(editor.view.dom)
  expect(editor.state.selection.head).toBe(5)
  editor.destroy()
  title.remove()
  element.remove()
})

test("an editor whose place is still loading takes the focus once it is on the page", async () => {
  const element = document.createElement("div")
  const editor = new Editor({ element, extensions: [StarterKit], content: "<p>Text</p>" })
  focusNow(editor, "end")
  document.body.append(element)
  await new Promise((resolve) => requestAnimationFrame(resolve))
  expect(document.activeElement).toBe(editor.view.dom)
  editor.destroy()
  element.remove()
})

test("an editor whose place loads for several frames still takes the focus, unless it moved", async () => {
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))
  const element = document.createElement("div")
  const editor = new Editor({ element, extensions: [StarterKit], content: "<p>Text</p>" })
  focusNow(editor, "end")
  await frame()
  await frame()
  document.body.append(element)
  await frame()
  expect(document.activeElement).toBe(editor.view.dom)

  const other = document.createElement("div")
  const later = new Editor({ element: other, extensions: [StarterKit], content: "<p>Text</p>" })
  const search = document.createElement("input")
  document.body.append(search)
  focusNow(later, "end")
  await frame()
  search.focus()
  document.body.append(other)
  await frame()
  expect(document.activeElement).toBe(search)
  editor.destroy()
  later.destroy()
  element.remove()
  other.remove()
  search.remove()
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
