import "../../../test/dom.ts"
import { afterEach, describe, expect, test } from "bun:test"
import { Editor } from "@tiptap/core"
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider"
import * as Y from "yjs"
import { typeInto } from "../../../test/editor.ts"
// Loaded after dom.ts registers the Lingui macro mock; static imports evaluate too early.
const { collabExtensions } = await import("./editor-extensions.ts")

const created: Editor[] = []
const providers: HocuspocusProvider[] = []
afterEach(() => {
  for (const provider of providers.splice(0)) provider.destroy()
  for (const editor of created.splice(0)) {
    editor.view.dom.parentElement?.remove()
    editor.destroy()
  }
})

/** Two panes showing one doc: two editors on one Yjs document and connection, as a split does. */
const panes = () => {
  const ydoc = new Y.Doc()
  // Never connects: the panes only need its presence (awareness).
  const provider = new HocuspocusProvider({
    websocketProvider: new HocuspocusProviderWebsocket({
      url: "ws://127.0.0.1:9",
      autoConnect: false,
    }),
    name: "doc:panes",
    document: ydoc,
  })
  providers.push(provider)
  const pane = () => {
    const element = document.createElement("div")
    document.body.append(element)
    const editor = new Editor({
      element,
      extensions: collabExtensions(ydoc, provider, { name: "Ana", color: "#336699" }),
    })
    created.push(editor)
    return editor
  }
  return [pane(), pane()] as const
}

describe("one doc in two panes", () => {
  test("typing in either pane shows in both", () => {
    const [left, right] = panes()
    left.commands.focus("end")
    typeInto(left, "left ")
    right.commands.focus("end")
    typeInto(right, "right")
    expect(left.getText()).toBe("left right")
    expect(right.getText()).toBe("left right")
  })

  test("undo in one pane takes back only what was typed in it", () => {
    const [left, right] = panes()
    left.commands.focus("end")
    typeInto(left, "mine")
    right.commands.focus("end")
    typeInto(right, " theirs")
    left.commands.undo()
    expect(left.getText()).toBe(" theirs")
    expect(right.getText()).toBe(" theirs")
    right.commands.undo()
    expect(right.getText()).toBe("")
  })
})
