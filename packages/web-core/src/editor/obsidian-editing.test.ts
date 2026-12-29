import "../../test/dom.ts"
import { describe, expect, test } from "bun:test"
import { Editor } from "@tiptap/core"
import { Collaboration } from "@tiptap/extension-collaboration"
import { extensions as shared } from "@audit/editor/extensions"
import * as Y from "yjs"
import { yUndoPluginKey } from "@tiptap/y-tiptap"
import { typeInto } from "../../test/editor.ts"
import { findKey, findMatches, FindReplace } from "./find-replace.ts"
import { moveBlock, ObsidianKeys } from "./obsidian-keys.ts"
import { WikilinkInput } from "../docs/wikilink-query.ts"

/** A doc editor bound to its own Y.Doc, as the collaborative editor is. */
const makeEditor = (html: string, ydoc = new Y.Doc()) => {
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: [
      ...shared,
      Collaboration.configure({ document: ydoc, field: "default" }),
      ObsidianKeys,
      FindReplace,
      WikilinkInput,
    ],
  })
  editor.commands.setContent(html)
  // What the test sets up is not part of the first undo step.
  yUndoPluginKey.getState(editor.state)?.undoManager.stopCapturing()
  return { editor, ydoc }
}

/** Mirrors every update of `a` into `b` and back, as two people editing one doc. */
const connect = (a: Y.Doc, b: Y.Doc) => {
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
  a.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin !== b) Y.applyUpdate(b, update, a)
  })
  b.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin !== a) Y.applyUpdate(a, update, b)
  })
}

const caretIn = (editor: Editor, text: string, offset = 0) => {
  let pos = -1
  editor.state.doc.descendants((node, at) => {
    if (pos !== -1) return false
    if (node.isText && node.text?.includes(text) === true)
      pos = at + node.text.indexOf(text) + offset
    return true
  })
  editor.commands.setTextSelection(pos)
}

const press = (editor: Editor, key: string) => editor.commands.keyboardShortcut(key)
/** The text of every non-empty text block, in order. */
const lines = (editor: Editor) => {
  const out: string[] = []
  editor.state.doc.descendants((node) => {
    if (!node.isTextblock) return true
    if (node.textContent !== "") out.push(node.textContent)
    return false
  })
  return out
}
/** The HTML without block ids. */
const html = (editor: Editor) => editor.getHTML().replaceAll(/ data-id="[^"]*"/g, "")

describe("find and replace in a note", () => {
  test("finds every match ignoring case, steps through them, and replaces all as one undo", () => {
    const { editor } = makeEditor("<p>Plan the plan.</p><p>PLAN again</p>")
    expect(findMatches(editor.state.doc, "plan", false)).toHaveLength(3)
    expect(findMatches(editor.state.doc, "plan", true)).toHaveLength(1)
    editor.commands.setFindQuery("plan")
    expect(editor.view.dom.querySelectorAll(".find-match")).toHaveLength(3)
    editor.commands.findStep(1)
    expect(editor.view.dom.querySelectorAll(".find-match-current")).toHaveLength(1)
    editor.commands.replaceAllMatches("goal")
    expect(lines(editor)).toEqual(["goal the goal.", "goal again"])
    editor.commands.undo()
    expect(lines(editor)).toEqual(["Plan the plan.", "PLAN again"])
    editor.destroy()
  })

  test("ignores accents, and a replacement covers the accented letters", () => {
    const { editor } = makeEditor("<p>Un café, un CAFÉ.</p>")
    expect(findMatches(editor.state.doc, "cafe", false)).toHaveLength(2)
    editor.commands.setFindQuery("cafe")
    editor.commands.replaceAllMatches("tea")
    expect(lines(editor)).toEqual(["Un tea, un tea."])
    editor.destroy()
  })

  test("a replacement also covers combining accents written after the letter", () => {
    const decomposed = "Un cafe\u0301, un CAFE\u0301S."
    const { editor } = makeEditor(`<p>${decomposed}</p>`)
    editor.commands.setFindQuery("cafe")
    editor.commands.replaceAllMatches("tea")
    expect(lines(editor)).toEqual(["Un tea, un teaS."])
    editor.destroy()
  })

  test("nothing is replaced while the editor is locked", () => {
    const { editor } = makeEditor("<p>one two one</p>")
    editor.commands.setFindQuery("one")
    editor.setEditable(false)
    expect(editor.commands.replaceMatch("1")).toBe(false)
    expect(editor.commands.replaceAllMatches("1")).toBe(false)
    expect(lines(editor)).toEqual(["one two one"])
    editor.destroy()
  })

  test("replacing one match moves on to the next; an empty query clears the highlights", () => {
    const { editor } = makeEditor("<p>one two one</p>")
    editor.commands.setTextSelection(1)
    editor.commands.setFindQuery("one")
    editor.commands.replaceMatch("1")
    expect(lines(editor)).toEqual(["1 two one"])
    expect(findKey.getState(editor.state)?.current).toBe(0)
    editor.commands.setFindQuery("")
    expect(editor.view.dom.querySelectorAll(".find-match")).toHaveLength(0)
    editor.destroy()
  })

  test("matches follow a collaborator's edit made while find is open", () => {
    const first = makeEditor("<p>alpha beta</p>")
    const second = makeEditor("", new Y.Doc())
    connect(first.ydoc, second.ydoc)
    first.editor.commands.setFindQuery("beta")
    expect(findKey.getState(first.editor.state)?.matches).toHaveLength(1)
    second.editor.commands.insertContentAt(second.editor.state.doc.content.size - 1, " beta")
    expect(findKey.getState(first.editor.state)?.matches).toHaveLength(2)
    first.editor.destroy()
    second.editor.destroy()
  })
})

describe("Obsidian's editing keys", () => {
  test("Alt+↑ and Alt+↓ move a list item with its children, and undo puts it back", () => {
    const { editor } = makeEditor(
      "<ul><li><p>first</p></li><li><p>second</p><ul><li><p>child</p></li></ul></li></ul>",
    )
    caretIn(editor, "second", 2)
    press(editor, "Alt-ArrowUp")
    expect(lines(editor).join("|")).toBe("second|child|first")
    press(editor, "Alt-ArrowDown")
    expect(lines(editor).join("|")).toBe("first|second|child")
    press(editor, "Alt-ArrowUp")
    editor.commands.undo()
    expect(lines(editor).join("|")).toBe("first|second|child")
    editor.destroy()
  })

  test("Alt+↑ moves a paragraph above the block before it; at the top nothing moves", () => {
    const { editor } = makeEditor("<h2>Title</h2><p>body</p>")
    caretIn(editor, "body")
    press(editor, "Alt-ArrowUp")
    expect(lines(editor)).toEqual(["body", "Title"])
    caretIn(editor, "body")
    expect(moveBlock(editor, -1)).toBe(false)
    editor.destroy()
  })

  test("Ctrl/⌘+L makes the line a task, then checks and unchecks it", () => {
    const { editor } = makeEditor("<p>buy milk</p>")
    caretIn(editor, "milk")
    press(editor, "Mod-l")
    expect(editor.getJSON().content?.[0]?.type).toBe("taskList")
    press(editor, "Mod-l")
    expect(editor.state.doc.firstChild?.firstChild?.attrs.checked).toBe(true)
    press(editor, "Mod-l")
    expect(editor.state.doc.firstChild?.firstChild?.attrs.checked).toBe(false)
    editor.destroy()
  })

  test("Ctrl/⌘+] and Ctrl/⌘+[ indent and unindent a list item", () => {
    const { editor } = makeEditor("<ul><li><p>a</p></li><li><p>b</p></li></ul>")
    caretIn(editor, "b")
    press(editor, "Mod-]")
    expect(html(editor)).toContain("<li><p>a</p><ul><li><p>b</p></li></ul></li>")
    press(editor, "Mod-[")
    expect(html(editor)).toContain("<li><p>a</p></li><li><p>b</p></li>")
    editor.destroy()
  })

  test("a mark or bracket typed over a selection wraps it instead of replacing it", async () => {
    const { editor } = makeEditor("<p>very important note</p>")
    caretIn(editor, "important")
    editor.commands.setTextSelection({
      from: editor.state.selection.from,
      to: editor.state.selection.from + "important".length,
    })
    await typeInto(editor, "*")
    expect(html(editor)).toContain("<em>important</em>")
    await typeInto(editor, "(")
    expect(lines(editor)).toEqual(["very (important) note"])
    // Without a selection, typing is plain typing.
    editor.commands.setTextSelection(1)
    await typeInto(editor, "(")
    expect(lines(editor)).toEqual(["(very (important) note"])
    editor.destroy()
  })
})

describe("paired brackets", () => {
  test("an opening bracket closes itself; typing the closer steps over it", async () => {
    const { editor } = makeEditor("<p>x</p>")
    editor.commands.setTextSelection(2)
    await typeInto(editor, " (a")
    expect(lines(editor)).toEqual(["x (a)"])
    await typeInto(editor, ") b")
    expect(lines(editor)).toEqual(["x (a) b"])
    editor.destroy()
  })

  test("[[Title]] typed with pairing still becomes one link, with no brackets left over", async () => {
    const { editor } = makeEditor("<p></p>")
    editor.commands.setTextSelection(1)
    await typeInto(editor, "See [[Plan")
    expect(lines(editor)).toEqual(["See [[Plan]]"])
    await typeInto(editor, "]]")
    const links: unknown[] = []
    editor.state.doc.descendants((node) => {
      if (node.type.name === "wikilink") links.push(node.attrs.title)
    })
    expect(links).toEqual(["Plan"])
    expect(editor.state.doc.textContent).not.toContain("]")
    editor.destroy()
  })

  test("[[engineering#34]] and [[engineering/Onboarding]] typed in full are links by name", async () => {
    const { editor } = makeEditor("<p></p>")
    editor.commands.setTextSelection(1)
    await typeInto(editor, "[[engineering#34")
    await typeInto(editor, "]] and [[engineering/Guides/Onboarding")
    await typeInto(editor, "]]")
    const links: unknown[] = []
    editor.state.doc.descendants((node) => {
      if (node.type.name === "wikilink") links.push([node.attrs.title, node.attrs.anchor])
    })
    // The server decides when it stores them: the task when `engineering` is a project the writer
    // may see, else the heading `34`; the doc at that path in the project.
    expect(links).toEqual([
      ["engineering", "34"],
      ["engineering/Guides/Onboarding", null],
    ])
    editor.destroy()
  })

  test("Backspace after an abandoned [[ removes its ]] too", async () => {
    const { editor } = makeEditor("<p></p>")
    editor.commands.setTextSelection(1)
    await typeInto(editor, "See [[")
    expect(lines(editor)).toEqual(["See [[]]"])
    press(editor, "Backspace")
    expect(lines(editor)).toEqual(["See []"])
    press(editor, "Backspace")
    expect(lines(editor)).toEqual(["See "])
    // A pair typed by hand is not this plugin's: Backspace leaves its closer to the browser.
    editor.commands.insertContent("[]")
    editor.commands.setTextSelection(editor.state.selection.from - 1)
    press(editor, "Backspace")
    expect(lines(editor)).toEqual(["See []"])
    editor.destroy()
  })

  test("Ctrl/⌘+K starts a Markdown link around the selection", () => {
    const { editor } = makeEditor("<p>docs here</p>")
    editor.commands.setTextSelection({ from: 1, to: 5 })
    editor.view.dom.dispatchEvent(
      new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }),
    )
    expect(lines(editor)).toEqual(["[docs]( here"])
    expect(editor.state.selection.from).toBe(8)
    editor.destroy()
  })
})
