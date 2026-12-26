import "../../test/dom.ts"
import { afterEach, describe, expect, test } from "bun:test"
import { Editor } from "@tiptap/core"
import { NodeSelection } from "@tiptap/pm/state"
import { typeInto } from "../../test/editor.ts"
import { AttachmentCaret } from "./attachment-caret.ts"

// Dynamic: the Lingui macro mock in test/dom.ts must be installed before the import graph loads.
const { createEditorExtensions } = await import("./extensions.ts")
const chatExtensions = createEditorExtensions().chat

const FILE = "0b5a2f3c-0000-4000-8000-0000000000f1"

const created: Editor[] = []
afterEach(() => {
  for (const editor of created.splice(0)) {
    editor.view.dom.parentElement?.remove()
    editor.destroy()
  }
})

/** A message of some text and then an attached file, the last block. */
const composer = () => {
  const element = document.createElement("div")
  document.body.append(element)
  const editor = new Editor({
    element,
    extensions: [...chatExtensions, AttachmentCaret],
    content: {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "see" }] },
        { type: "fileAttachment", attrs: { fileId: FILE, name: "notes.txt", size: 12 } },
      ],
    },
  })
  created.push(editor)
  return editor
}

const attachmentPos = (editor: Editor) => {
  let found = -1
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === "fileAttachment") found = pos
  })
  return found
}

const blocks = (editor: Editor) => (editor.getJSON().content ?? []).map((block) => block.type ?? "")

const click = (editor: Editor) => {
  const { view } = editor
  const pos = attachmentPos(editor)
  const node = editor.state.doc.nodeAt(pos)
  if (node === null) throw new Error("no attachment")
  return view.someProp("handleClickOn", (handle) =>
    handle(view, pos + 1, node, pos, new MouseEvent("click"), true),
  )
}

describe("an attached file in the composer", () => {
  test("a click puts the caret after it, and typing keeps it", () => {
    const editor = composer()
    expect(click(editor)).toBe(true)
    typeInto(editor, "more")
    expect(blocks(editor)).toEqual(["paragraph", "fileAttachment", "paragraph"])
    expect(editor.getText()).toContain("more")
  })

  test("typed while selected from the keyboard, the text goes after it", () => {
    const editor = composer()
    editor.commands.setNodeSelection(attachmentPos(editor))
    typeInto(editor, "x")
    expect(blocks(editor)).toEqual(["paragraph", "fileAttachment", "paragraph"])
    expect(editor.state.doc.lastChild?.textContent).toBe("x")
  })

  test("Backspace and Delete still remove it when it is selected", () => {
    for (const key of ["Backspace", "Delete"]) {
      const editor = composer()
      editor.commands.setNodeSelection(attachmentPos(editor))
      expect(editor.state.selection).toBeInstanceOf(NodeSelection)
      editor.commands.keyboardShortcut(key)
      expect(blocks(editor)).not.toContain("fileAttachment")
    }
  })

  test("a click on one of two attached files adds no empty line between them", () => {
    const element = document.createElement("div")
    document.body.append(element)
    const editor = new Editor({
      element,
      extensions: [...chatExtensions, AttachmentCaret],
      content: {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "see" }] },
          { type: "fileAttachment", attrs: { fileId: FILE, name: "a.txt", size: 1 } },
          { type: "fileAttachment", attrs: { fileId: FILE, name: "b.txt", size: 1 } },
        ],
      },
    })
    created.push(editor)
    const { view } = editor
    const first = editor.state.doc.child(0).nodeSize
    const node = editor.state.doc.nodeAt(first)
    if (node === null) throw new Error("no attachment")
    view.someProp("handleClickOn", (handle) =>
      handle(view, first + 1, node, first, new MouseEvent("click"), true),
    )
    typeInto(editor, "more")
    expect(blocks(editor)).toEqual(["paragraph", "fileAttachment", "fileAttachment", "paragraph"])
    expect(editor.state.doc.lastChild?.textContent).toBe("more")
  })
})
