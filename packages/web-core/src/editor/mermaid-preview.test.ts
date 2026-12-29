import "../../test/dom.ts"
import { afterEach, describe, expect, mock, test } from "bun:test"
import { Editor, type JSONContent } from "@tiptap/core"

// No Mermaid here: every diagram draws as an empty picture.
mock.module("./mermaid.ts", () => ({
  isDark: () => false,
  renderDiagram: () => Promise.resolve({ svg: "<svg></svg>" }),
}))
// Dynamic: the Lingui macro mock in test/dom.ts must be installed before the import graph loads.
const { createEditorExtensions } = await import("./extensions.ts")
const extensions = createEditorExtensions().base

const paragraph = (value: string): JSONContent => ({
  type: "paragraph",
  content: [{ type: "text", text: value }],
})
const diagram = (source: string): JSONContent => ({
  type: "codeBlock",
  attrs: { language: "mermaid" },
  content: [{ type: "text", text: source }],
})

const created: Editor[] = []
afterEach(() => {
  for (const editor of created.splice(0)) {
    editor.view.dom.parentElement?.remove()
    editor.destroy()
  }
})

const open = (content: JSONContent[]) => {
  const element = document.createElement("div")
  document.body.append(element)
  const editor = new Editor({ element, extensions, content: { type: "doc", content } })
  created.push(editor)
  return editor
}

/** What is drawn: each preview's place among the blocks, and the hidden sources. */
const drawn = (editor: Editor) => ({
  previews: editor.view.dom.querySelectorAll(".mermaid-preview").length,
  hidden: [...editor.view.dom.querySelectorAll("pre.mermaid-source-hidden")].map(
    (pre) => pre.textContent,
  ),
})

/** Where the block at `index` starts. */
const blockAt = (editor: Editor, index: number) => {
  let pos = 0
  for (let at = 0; at < index; at++) pos += editor.state.doc.child(at).nodeSize
  return pos
}

describe("diagram previews follow the edits", () => {
  test("typing elsewhere keeps each diagram's preview, once", () => {
    const editor = open([paragraph("intro"), diagram("graph TD; A-->B"), paragraph("outro")])
    expect(drawn(editor)).toEqual({ previews: 1, hidden: ["graph TD; A-->B"] })
    editor.commands.insertContentAt(3, "more ")
    editor.commands.insertContentAt(editor.state.doc.content.size - 1, " words")
    expect(drawn(editor)).toEqual({ previews: 1, hidden: ["graph TD; A-->B"] })
  })

  test("a deleted diagram leaves no preview behind", () => {
    const editor = open([paragraph("intro"), diagram("graph TD; A-->B"), paragraph("outro")])
    const from = blockAt(editor, 1)
    editor.commands.deleteRange({ from, to: from + editor.state.doc.child(1).nodeSize })
    expect(drawn(editor)).toEqual({ previews: 0, hidden: [] })
  })

  test("a block that becomes a diagram, or stops being one, is drawn again", () => {
    const editor = open([paragraph("intro"), diagram("graph TD; A-->B"), paragraph("outro")])
    const second = blockAt(editor, 1)
    editor.commands.insertContentAt(second, diagram("graph LR; C-->D"))
    expect(drawn(editor)).toEqual({ previews: 2, hidden: ["graph LR; C-->D", "graph TD; A-->B"] })
    editor.commands.command(({ tr }) => {
      tr.setNodeMarkup(second, undefined, { language: "js" })
      return true
    })
    expect(drawn(editor)).toEqual({ previews: 1, hidden: ["graph TD; A-->B"] })
  })

  test("a diagram's edited source is drawn again, its neighbour's kept", () => {
    const editor = open([diagram("graph TD; A-->B"), diagram("graph LR; C-->D")])
    const at = blockAt(editor, 1) + 1
    editor.commands.command(({ tr }) => {
      tr.insertText("%% note ", at)
      return true
    })
    expect(drawn(editor)).toEqual({
      previews: 2,
      hidden: ["graph TD; A-->B", "%% note graph LR; C-->D"],
    })
  })
})
