import "../../test/dom.ts"
import { afterEach, describe, expect, test } from "bun:test"
import { QueryClient } from "@tanstack/query-core"
import { Editor, type JSONContent } from "@tiptap/core"
import type { EntityRef } from "@audit/domain/docs/schema"
import type { EntityId } from "@audit/domain/ids"
import type { JsonNode } from "@audit/editor/json"
import { entityRefQuery } from "../docs/queries.ts"

// Dynamic: the Lingui macro mock in test/dom.ts must be installed before the import graph loads.
const { RestrictedClipboard, readerText } = await import("./restricted-clipboard.ts")
const { createEditorExtensions } = await import("./extensions.ts")
const baseExtensions = createEditorExtensions().base

const SECRET = "0b5a2f3c-0000-4000-8000-000000000001"
const SECRET_TASK = "0b5a2f3c-0000-4000-8000-000000000002"
const OPEN = "0b5a2f3c-0000-4000-8000-000000000003"

const created: Editor[] = []
afterEach(() => {
  for (const editor of created.splice(0)) {
    editor.view.dom.parentElement?.remove()
    editor.destroy()
  }
})

const readerCache = () => {
  const queryClient = new QueryClient()
  const set = (id: string, ref: Partial<EntityRef>) =>
    queryClient.setQueryData(entityRefQuery(id as EntityId).queryKey, {
      id: id as EntityId,
      restricted: false,
      deleted: false,
      ...ref,
    })
  set(SECRET, { restricted: true })
  set(SECRET_TASK, { restricted: true })
  set(OPEN, { type: "doc", title: "Roadmap" })
  return queryClient
}

const linked: JSONContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        { type: "text", text: "see " },
        {
          type: "wikilink",
          attrs: { targetType: "doc", targetId: SECRET, title: "Zebra Classified", alias: "Okapi" },
        },
        { type: "text", text: " and " },
        { type: "mention", attrs: { id: SECRET_TASK, type: "task", label: "Hippo task" } },
        { type: "text", text: " and " },
        { type: "wikilink", attrs: { targetType: "doc", targetId: OPEN, title: "Roadmap" } },
      ],
    },
  ],
}

const editorWith = (queryClient: QueryClient, content: JSONContent) => {
  const element = document.createElement("div")
  document.body.append(element)
  const editor = new Editor({
    element,
    extensions: [...baseExtensions, RestrictedClipboard.configure({ queryClient })],
    content,
  })
  created.push(editor)
  return editor
}

const refsOf = (editor: Editor) => {
  const found: Record<string, unknown>[] = []
  editor.state.doc.descendants((node) => {
    if (node.type.name === "wikilink" || node.type.name === "mention") found.push(node.attrs)
  })
  return found
}

const copyAll = (editor: Editor) => {
  editor.commands.selectAll()
  return editor.view.serializeForClipboard(editor.state.selection.content())
}

describe("copying links to items the reader may not see", () => {
  test("text and HTML read Restricted item, never the stored title or alias", () => {
    const { dom, text } = copyAll(editorWith(readerCache(), linked))
    for (const copied of [dom.innerHTML, text]) {
      expect(copied).not.toContain("Zebra")
      expect(copied).not.toContain("Okapi")
      expect(copied).not.toContain("Hippo")
      expect(copied).toContain("Restricted item")
      expect(copied).toContain("Roadmap")
    }
    expect(dom.innerHTML).toContain(SECRET)
  })

  test("a target not checked yet is copied as restricted too", () => {
    const { text } = copyAll(editorWith(new QueryClient(), linked))
    expect(text).not.toContain("Zebra")
    expect(text).not.toContain("Roadmap")
  })

  test("cut and pasted back in place, the links keep their ids and stored titles", () => {
    const editor = editorWith(readerCache(), linked)
    const before = refsOf(editor)
    const { dom } = copyAll(editor)
    editor.commands.deleteSelection()
    expect(refsOf(editor)).toEqual([])
    editor.view.pasteHTML(dom.innerHTML)
    expect(refsOf(editor)).toEqual(before)
  })

  test("pasted into another editor, the link keeps its target but not the title", () => {
    const { dom } = copyAll(editorWith(readerCache(), linked))
    const other = editorWith(readerCache(), { type: "doc", content: [{ type: "paragraph" }] })
    other.view.pasteHTML(dom.innerHTML)
    const [secret, task] = refsOf(other)
    expect(secret).toMatchObject({ targetId: SECRET, title: "Restricted item", alias: null })
    expect(task).toMatchObject({ id: SECRET_TASK, label: "Restricted item" })
  })

  test("pasting a second copy where the link already is takes the stored title", () => {
    const editor = editorWith(readerCache(), linked)
    const { dom } = copyAll(editorWith(readerCache(), linked))
    editor.commands.setTextSelection(editor.state.doc.content.size - 1)
    editor.view.pasteHTML(dom.innerHTML)
    const titles = refsOf(editor)
      .filter((attrs) => attrs.targetId === SECRET)
      .map((attrs) => attrs.title)
    expect(titles).toEqual(["Zebra Classified", "Zebra Classified"])
  })
})

describe("a message's text as its reader copies it", () => {
  test("a masked mention reads Restricted item, a visible link its title", async () => {
    const body = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "ask " },
            { type: "mention", attrs: { id: SECRET_TASK, type: "task", label: "" } },
          ],
        },
        {
          type: "paragraph",
          content: [
            { type: "wikilink", attrs: { targetType: "doc", targetId: OPEN, title: "Roadmap" } },
          ],
        },
      ],
    } as JsonNode
    expect(await readerText(readerCache(), body)).toBe("ask @Restricted item\n\nRoadmap")
  })
})
