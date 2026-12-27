import "../../../test/dom.ts"
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { Editor } from "@tiptap/core"
import { StarterKit } from "@tiptap/starter-kit"
import type { DocNode } from "@audit/domain/docs/schema"
import type { DocId, EntityId } from "@audit/domain/ids"
import { serveApi } from "@audit/web-core/test/api"
import { renderWithProviders } from "../../../test/render.tsx"
import type { DocTab } from "@audit/web-core/docs/tabs"
// Loaded after dom.ts registers the Lingui macro mock; static imports evaluate too early.
const { TabBar } = await import("./tab-bar.tsx")
const { StatusBar } = await import("./status-bar.tsx")
const { DocTree } = await import("./doc-tree.tsx")

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}` as DocId

const node = (n: number, title: string, parent: string = "project-1"): DocNode => ({
  id: id(n),
  parentId: parent as EntityId,
  projectId: null,
  title,
  icon: null,
  position: `a${n}`,
  restricted: false,
  reviewEveryDays: null,
  ownerUserId: null,
  verifiedAt: null,
  lastEditedAt: null,
  updatedAt: new Date(0),
  version: 1,
  createdBy: null,
  dailyDate: null,
  personal: false,
  properties: {},
  aliases: [],
})

const tab = (n: number): DocTab => ({ id: id(n), projectKey: null, reading: false, lastActive: n })

beforeEach(() => serveApi(() => Response.json([])))
afterEach(cleanup)

describe("tab bar", () => {
  const props = () => ({
    label: "Open documents",
    tabs: [tab(1), tab(2), tab(3)],
    activeId: id(1),
    docs: [node(1, "Plan"), node(2, "Notes"), node(3, "Pinned one")],
    pinned: new Set<string>([id(3)]),
    bookmarked: new Set<string>(),
    hrefFor: (entry: DocTab) => `/docs/${entry.id}`,
    onActivate: mock(),
    onClose: mock(),
    onCloseOthers: mock(),
    onTogglePin: mock(),
    onToggleBookmark: mock(),
    onReveal: mock(),
    onDropTab: mock(),
    onNewTab: mock(),
    onDragChange: mock(),
    focused: true,
  })

  test("a click shows a tab, middle-click and × close it, + opens a new tab", async () => {
    const handlers = props()
    const view = await renderWithProviders(<TabBar {...handlers} />)
    const nav = view.getByRole("navigation", { name: "Open documents" })
    expect(within(nav).getByRole("link", { name: "Plan" }).getAttribute("aria-current")).toBe(
      "page",
    )
    fireEvent.click(within(nav).getByRole("link", { name: "Notes" }))
    expect(handlers.onActivate).toHaveBeenCalledWith(tab(2))
    fireEvent(
      within(nav).getByRole("link", { name: "Notes" }),
      new MouseEvent("auxclick", { bubbles: true, button: 1 }),
    )
    expect(handlers.onClose).toHaveBeenCalledWith(id(2))
    fireEvent.click(within(nav).getByRole("button", { name: "Close Plan" }))
    expect(handlers.onClose).toHaveBeenCalledWith(id(1))
    fireEvent.click(within(nav).getByRole("button", { name: "New tab" }))
    expect(handlers.onNewTab).toHaveBeenCalledTimes(1)
  })

  test("a pinned tab has no close button and ignores middle-click; its pin unpins it", async () => {
    const handlers = props()
    const view = await renderWithProviders(<TabBar {...handlers} />)
    const nav = view.getByRole("navigation", { name: "Open documents" })
    expect(within(nav).queryByRole("button", { name: "Close Pinned one" })).toBeNull()
    fireEvent(
      within(nav).getByRole("link", { name: "Pinned one" }),
      new MouseEvent("auxclick", { bubbles: true, button: 1 }),
    )
    expect(handlers.onClose).not.toHaveBeenCalled()
    fireEvent.click(within(nav).getByRole("button", { name: "Unpin Pinned one" }))
    expect(handlers.onTogglePin).toHaveBeenCalledWith(id(3))
  })
})

describe("status bar", () => {
  test("counts backlinks, words and selected words, and switches the view", async () => {
    serveApi(({ url }) =>
      url.pathname === `/api/entities/${id(1)}/backlinks`
        ? Response.json([
            {
              type: "doc",
              items: [
                {
                  sourceId: id(5),
                  sourceType: "doc",
                  sourceTitle: "Source",
                  kinds: ["wikilink"],
                  snippet: "",
                  updatedAt: new Date(0).toISOString(),
                },
              ],
            },
          ])
        : undefined,
    )
    const editor = new Editor({
      element: document.createElement("div"),
      extensions: [StarterKit],
      content: "<p>one two three</p>",
    })
    const onViewChange = mock()
    const view = await renderWithProviders(
      <StatusBar
        docId={id(1)}
        editor={editor}
        view="edit"
        views={["read", "edit", "source"]}
        onViewChange={onViewChange}
        presence={[{ name: "Rosa", color: "#000000" }]}
        sync="synced"
        onShowBacklinks={() => undefined}
      />,
    )
    const bar = view.getByLabelText("Status bar")
    await waitFor(() => expect(bar.textContent).toContain("1 backlink"))
    expect(bar.textContent).toContain("3 words")
    expect(bar.textContent).toContain("13 characters")
    expect(within(bar).getByRole("list", { name: "Also here" }).textContent).toContain("Rosa")
    act(() => void editor.commands.setTextSelection({ from: 1, to: 8 }))
    await waitFor(() => expect(bar.textContent).toContain("2 words selected"))
    await userEvent.click(within(bar).getByRole("button", { name: "View: Edit" }))
    await userEvent.click(await view.findByRole("menuitemradio", { name: "Read" }))
    expect(onViewChange).toHaveBeenCalledWith("read")
    editor.destroy()
  })
})

describe("file tree selection", () => {
  test("Alt-click adds docs, Shift-click selects a range; the bar offers bulk actions", async () => {
    const docs = [node(1, "Alpha"), node(2, "Beta"), node(3, "Gamma"), node(4, "Delta")]
    const onToggleBookmark = mock()
    const view = await renderWithProviders(
      <DocTree
        docs={docs}
        activeDocId={id(1)}
        hrefFor={(docId) => `/docs/${docId}`}
        onToggleBookmark={onToggleBookmark}
        rootId={"project-1" as EntityId}
      />,
      { route: `/docs/${id(1)}` },
    )
    fireEvent.click(view.getByRole("link", { name: "Beta" }), { altKey: true })
    let bar = view.getByRole("toolbar", { name: "Selected documents" })
    expect(bar.textContent).toContain("1 selected")
    fireEvent.click(view.getByRole("link", { name: "Delta" }), { shiftKey: true })
    bar = view.getByRole("toolbar", { name: "Selected documents" })
    expect(bar.textContent).toContain("3 selected")
    expect(
      view.getAllByRole("treeitem").filter((row) => row.getAttribute("aria-selected") === "true"),
    ).toHaveLength(3)
    expect(within(bar).getByRole("button", { name: "Move…" })).toBeDefined()
    expect(within(bar).getByRole("button", { name: "Delete…" })).toBeDefined()
    fireEvent.click(within(bar).getByRole("button", { name: "Bookmark" }))
    expect(onToggleBookmark.mock.calls[0]?.[0].map((doc: DocNode) => doc.title)).toEqual([
      "Beta",
      "Gamma",
      "Delta",
    ])
    expect(view.queryByRole("toolbar", { name: "Selected documents" })).toBeNull()
  })
})
