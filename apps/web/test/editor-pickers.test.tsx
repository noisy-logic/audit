/**
 * Every caret picker in every editor, inside a `Suspense` as the app places editors, while the
 * answers the picked chip and the `[[` menu read (the target, the project list) are still on their
 * way. A read that suspended took the editor off the page: the focus and the next keys went with
 * it, the list stayed unplaced, and saving did nothing.
 */
import "../../../packages/web-core/test/dom.ts"
import { afterEach, describe, expect, test } from "bun:test"
import type { HocuspocusProvider } from "@hocuspocus/provider"
import type { Editor } from "@tiptap/core"
import { QueryClient, QueryClientProvider } from "@tanstack/solid-query"
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/solid-router"
import { Suspense, type JSX } from "solid-js"
import { Awareness } from "y-protocols/awareness"
import * as Y from "yjs"
import { render, settle } from "../../../packages/kit/test/dom.ts"
import { editorOf, typeInto } from "../../../packages/web-core/test/editor.ts"
import { serveApi } from "../../../packages/web-core/test/api.ts"
import { CollabEditor } from "../src/editor/collab-editor.tsx"
import { Composer } from "../src/editor/composer.tsx"
import { RichTextEditor } from "../src/editor/rich-text-editor.tsx"

const projectId = "018f0000-0000-7000-8000-000000000001"
const project = { id: projectId, slug: "eng" }
const hit = {
  entityId: "018f0000-0000-7000-8000-000000000009",
  type: "task",
  title: "Target task",
  url: "/p/eng/t/2",
  snippet: "",
  projectId,
  updatedAt: "2026-01-01T00:00:00.000Z",
}

/** Answers held back until the test ends: what a chip or a menu reads stays on its way. */
let held: Array<() => void> = []
afterEach(() => {
  for (const release of held) release()
  held = []
})

const serve = () =>
  serveApi((request) => {
    const path = request.url.pathname
    if (path.startsWith("/api/projects/at/")) return Response.json({ projectId, slug: "eng" })
    if (path === "/api/search") return Response.json({ hits: [hit], nextCursor: null })
    if (path === "/api/search/quick") return Response.json([hit])
    if (path === "/api/search/docs") return Response.json([])
    if (path === "/api/tags/suggest") return Response.json([])
    // The project list, the target's reference, anything else: on its way.
    const { promise, resolve } = Promise.withResolvers<Response>()
    held.push(() => resolve(Response.json({ _tag: "NotFound" }, { status: 404 })))
    return promise
  })

/** `ui` in the app's contexts, inside the `Suspense` an editor sits in on a page. */
const mountSuspended = async (ui: () => JSX.Element) => {
  serve()
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => <Suspense fallback={<p>Loading the editor</p>}>{ui()}</Suspense>,
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  })
  const shown = render(() => (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  ))
  await settle()
  return shown
}

const provider = (ydoc: Y.Doc) =>
  ({
    isSynced: true,
    awareness: new Awareness(ydoc),
    on: () => undefined,
    off: () => undefined,
  }) as unknown as HocuspocusProvider

interface Saved {
  count: number
}

/** The editors a picker opens in: a saved value, a comment, the chat composer, a live doc. */
const EDITORS: ReadonlyArray<{
  readonly name: string
  readonly embeds: boolean
  readonly ui: (saved: Saved) => JSX.Element
}> = [
  {
    name: "a description",
    embeds: true,
    ui: (saved) => (
      <RichTextEditor
        value={null}
        label="Description"
        project={project}
        tags
        onSave={() => {
          saved.count += 1
        }}
        onCancel={() => undefined}
      />
    ),
  },
  {
    name: "a comment",
    embeds: false,
    ui: (saved) => (
      <RichTextEditor
        value={null}
        label="New comment"
        project={project}
        compact
        onSave={() => {
          saved.count += 1
        }}
        onCancel={() => undefined}
      />
    ),
  },
  {
    name: "the composer",
    embeds: false,
    ui: (saved) => (
      <Composer
        label="Message"
        project={project}
        onSend={() => {
          saved.count += 1
        }}
      />
    ),
  },
  {
    name: "a live doc",
    embeds: true,
    ui: () => {
      const ydoc = new Y.Doc()
      return (
        <CollabEditor
          label="Document content"
          editable
          docId="018f0000-0000-7000-8000-0000000000d0"
          docTitle="Here"
          project={project}
          source={{
            ydoc,
            provider: provider(ydoc),
            user: { name: "Ada", color: "var(--chart-1)" },
          }}
        />
      )
    },
  },
]

/** What is typed, and the node the choice becomes. */
const PICKERS: ReadonlyArray<{
  readonly typed: string
  readonly node: string
  readonly embedOnly?: boolean
}> = [
  { typed: "@Pick", node: "mention" },
  { typed: "[[Pick", node: "wikilink" },
  { typed: "![[Pick", node: "embed", embedOnly: true },
  { typed: "#2", node: "wikilink" },
  { typed: "[[eng#2", node: "wikilink" },
]

const CHOICES = ["Enter", "Tab", "click"] as const

const key = (editor: Editor, name: string) =>
  editor.view.dom.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }))

const listbox = () => document.querySelector<HTMLElement>("[role=listbox]")

const choose = (editor: Editor, how: (typeof CHOICES)[number]) => {
  if (how !== "click") {
    key(editor, how)
    return
  }
  const id = editor.view.dom.getAttribute("aria-activedescendant")
  const option = id === null ? null : document.getElementById(id)
  if (option === null) throw new Error("no highlighted option to click")
  option.click()
}

/** The nodes of `type` in the document. */
const nodesOf = (editor: Editor, type: string) => {
  let count = 0
  editor.state.doc.descendants((node) => {
    if (node.type.name === type) count += 1
  })
  return count
}

/** The option the menu ends on for `typed`: `[[eng#2` highlights the project, then the task. */
const reachTask = async (editor: Editor, typed: string) => {
  if (typed !== "[[eng#2") return
  // The project row comes first; the task is the next one.
  key(editor, "ArrowDown")
  await settle()
}

describe.each(EDITORS)("in $name", (place) => {
  const pickers = PICKERS.filter((picker) => place.embeds || picker.embedOnly !== true)

  describe.each(pickers)("$typed", (picker) => {
    test.each(CHOICES)("chosen by %s, while its data loads, keeps the editor", async (how) => {
      const saved: Saved = { count: 0 }
      const { screen } = await mountSuspended(() => place.ui(saved))
      const editor = editorOf(screen.getByRole("textbox"))
      editor.commands.focus()
      await settle()
      typeInto(editor, "Before ")
      typeInto(editor, picker.typed)
      await settle()
      await settle()
      // Placed on screen: a list never placed sat below the page, hidden.
      expect(listbox()?.parentElement?.style.top ?? "").not.toBe("")
      await reachTask(editor, picker.typed)
      choose(editor, how)
      await settle()
      await settle()

      // The editor stayed on the page, focused; the fallback never showed.
      expect(screen.queryByText("Loading the editor")).toBeNull()
      expect(editor.view.dom.isConnected).toBe(true)
      expect(editor.view.hasFocus()).toBe(true)
      expect(listbox()).toBeNull()
      // One node for one choice, nothing of the typed trigger left.
      expect(nodesOf(editor, picker.node)).toBe(1)
      expect(editor.getText()).not.toContain("[[")
      expect(editor.getText()).not.toContain("]]")
      expect(editor.getText()).not.toContain("Pick")
      expect(editor.getText()).toStartWith("Before ")
      // The next keys still go into the text.
      typeInto(editor, "after")
      expect(editor.getText()).toContain("after")
    })
  })

  test("text right behind the caret stays after the chosen link", async () => {
    const { screen } = await mountSuspended(() => place.ui({ count: 0 }))
    const editor = editorOf(screen.getByRole("textbox"))
    editor.commands.focus()
    await settle()
    typeInto(editor, "Before  tail")
    editor.commands.setTextSelection(1 + "Before ".length)
    typeInto(editor, "#2")
    await settle()
    await settle()
    key(editor, "Enter")
    await settle()
    expect(nodesOf(editor, "wikilink")).toBe(1)
    expect(editor.getText()).toStartWith("Before ")
    expect(editor.getText()).toEndWith(" tail")
  })

  test("a link chosen inside a closed [[ ]] takes the brackets' place", async () => {
    const { screen } = await mountSuspended(() => place.ui({ count: 0 }))
    const editor = editorOf(screen.getByRole("textbox"))
    editor.commands.focus()
    await settle()
    // The brackets pair as they are typed: `[[]]`, the caret between them.
    typeInto(editor, "See [[")
    expect(editor.getText()).toBe("See [[]]")
    typeInto(editor, "Pick")
    await settle()
    await settle()
    key(editor, "Enter")
    await settle()
    expect(nodesOf(editor, "wikilink")).toBe(1)
    expect(editor.getText()).not.toContain("]]")
    expect(editor.getText()).not.toContain("[[")
  })
})

describe("saving straight after a pick", () => {
  test.each(EDITORS.slice(0, 3))("in $name sends the text", async (place) => {
    const saved: Saved = { count: 0 }
    const { screen } = await mountSuspended(() => place.ui(saved))
    const editor = editorOf(screen.getByRole("textbox"))
    editor.commands.focus()
    await settle()
    typeInto(editor, "Blocked by #2")
    await settle()
    await settle()
    key(editor, "Enter")
    await settle()
    // The chat composer sends on Enter, the others on Ctrl/⌘+Enter.
    if (place.name === "the composer") key(editor, "Enter")
    else editor.commands.keyboardShortcut("Mod-Enter")
    await settle()
    expect(saved.count).toBe(1)
  })
})
