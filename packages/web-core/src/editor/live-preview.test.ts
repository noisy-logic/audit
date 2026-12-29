import "../../test/dom.ts"
import { afterEach, describe, expect, test } from "bun:test"
import { Editor, type JSONContent } from "@tiptap/core"

// Dynamic: the Lingui macro mock in test/dom.ts must be installed before the import graph loads.
const { createEditorExtensions } = await import("./extensions.ts")
const { LivePreview, livePreviewKey } = await import("./live-preview.ts")

const TASK = "018f0000-0000-7000-8000-000000000009"
const DOC = "018f0000-0000-7000-8000-0000000000d0"

const link = (targetType: string, targetId: string, title: string): JSONContent => ({
  type: "wikilink",
  attrs: { targetType, targetId, anchor: null, alias: null, title },
})

const created: Editor[] = []
afterEach(() => {
  for (const editor of created.splice(0)) {
    editor.view.dom.parentElement?.remove()
    editor.destroy()
  }
})

/** A focused editor whose one paragraph holds `inline`, the caret at its end. */
const open = (inline: ReadonlyArray<JSONContent>) => {
  const element = document.createElement("div")
  document.body.append(element)
  const editor = new Editor({
    element,
    extensions: [
      ...createEditorExtensions().base,
      LivePreview.configure({ loadTitle: async (id) => (id === DOC ? "Onboarding" : "#34") }),
    ],
    content: { type: "doc", content: [{ type: "paragraph", content: [...inline] }] },
  })
  created.push(editor)
  editor.commands.focus("end")
  editor.view.dispatch(editor.state.tr.setMeta(livePreviewKey, { focused: true }))
  return editor
}

const revealed = (editor: Editor) =>
  [...editor.view.dom.querySelectorAll("[data-live-syntax]")].map((node) => node.textContent)

/** Lets the title the reveal asked for come in: the loader answers at once, a few promise steps on. */
const settle = async () => {
  for (let step = 0; step < 5; step++) await Promise.resolve()
}

describe("revealed link source", () => {
  test("a task link the caret's line holds keeps its chip: its Markdown is the bare ref", async () => {
    const editor = open([{ type: "text", text: "Blocked by " }, link("task", TASK, "#34")])
    await settle()
    expect(revealed(editor)).toEqual([])
    expect(editor.view.dom.querySelector(".live-source-hidden")).toBeNull()
  })

  test("a doc link the caret's line holds shows its source", async () => {
    const editor = open([{ type: "text", text: "See " }, link("doc", DOC, "Onboarding")])
    await settle()
    expect(revealed(editor).join("")).toBe("[[Onboarding]]")
  })
})
