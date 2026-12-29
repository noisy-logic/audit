/**
 * The Solid editor binding, through its three ways to be used: two collaborative editors on one
 * shared document, the saved-value editor's keys, the slash menu by keyboard, and a hundred
 * mounts that leave nothing behind.
 */
import "../../../packages/web-core/test/dom.ts"
import { describe, expect, test } from "bun:test"
import type { RichDoc } from "@audit/domain/tasks/schema"
import type { HocuspocusProvider } from "@hocuspocus/provider"
import { QueryClient, QueryClientProvider } from "@tanstack/solid-query"
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/solid-router"
import { createSignal, Show, type JSX } from "solid-js"
import { Awareness } from "y-protocols/awareness"
import * as Y from "yjs"
import { render, settle } from "../../../packages/kit/test/dom.ts"
import { editorOf, typeInto } from "../../../packages/web-core/test/editor.ts"
import { serveApi } from "../../../packages/web-core/test/api.ts"
import { CollabEditor } from "../src/editor/collab-editor.tsx"
import { RichTextEditor } from "../src/editor/rich-text-editor.tsx"

/** `ui` inside the app's contexts: queries and a router on a memory history. */
const mountInApp = async (ui: () => JSX.Element) => {
  serveApi(() => undefined)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createRouter({
    routeTree: createRootRoute({ component: ui }),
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

/** A connection stand-in: synced, with presence, events never fired. */
const provider = (ydoc: Y.Doc) =>
  ({
    isSynced: true,
    awareness: new Awareness(ydoc),
    on: () => undefined,
    off: () => undefined,
  }) as unknown as HocuspocusProvider

/** Two Yjs documents that pass every update to each other, as the server would. */
const linked = () => {
  const a = new Y.Doc()
  const b = new Y.Doc()
  a.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin !== "remote") Y.applyUpdate(b, update, "remote")
  })
  b.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin !== "remote") Y.applyUpdate(a, update, "remote")
  })
  return [a, b] as const
}

const textboxes = (screen: { getAllByRole: (role: string) => HTMLElement[] }) =>
  screen.getAllByRole("textbox").map(editorOf)

describe("the collaborative editor", () => {
  test("two editors on one document see each other's typing, and each undoes only its own", async () => {
    const [a, b] = linked()
    const { screen } = await mountInApp(() => (
      <>
        <CollabEditor
          label="Pane A"
          editable
          source={{
            ydoc: a,
            provider: provider(a),
            user: { name: "Ada", color: "var(--chart-1)" },
          }}
        />
        <CollabEditor
          label="Pane B"
          editable
          source={{ ydoc: b, provider: provider(b), user: { name: "Bo", color: "var(--chart-2)" } }}
        />
      </>
    ))
    const [left, right] = textboxes(screen)
    if (left === undefined || right === undefined) throw new Error("two editors expected")
    left.commands.focus("end")
    typeInto(left, "Hello from A")
    await settle()
    expect(right.getText()).toContain("Hello from A")

    right.commands.focus("end")
    typeInto(right, " and B")
    await settle()
    expect(left.getText()).toContain("Hello from A and B")

    // Undo in A takes back A's typing only; B's words stay in both.
    left.commands.undo()
    await settle()
    expect(left.getText()).not.toContain("Hello from A")
    expect(left.getText()).toContain("and B")
    expect(right.getText()).toBe(left.getText())
  })
})

describe("the saved-value editor", () => {
  const doc = (text: string): RichDoc => ({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  })

  test("Ctrl+Enter saves what was typed; Escape with changes asks before discarding", async () => {
    const saved: RichDoc[] = []
    let cancelled = 0
    const { screen } = await mountInApp(() => (
      <RichTextEditor
        value={doc("First")}
        label="Description"
        onSave={(value) => {
          saved.push(value)
        }}
        onCancel={() => {
          cancelled += 1
        }}
      />
    ))
    const [editor] = textboxes(screen)
    if (editor === undefined) throw new Error("no editor")
    typeInto(editor, " draft")
    editor.commands.keyboardShortcut("Mod-Enter")
    await settle()
    expect(JSON.stringify(saved[0])).toContain("First draft")

    editor.commands.keyboardShortcut("Escape")
    await settle()
    expect(cancelled).toBe(0)
    expect(screen.getByRole("alertdialog", { name: "Discard your changes?" })).toBeTruthy()
    screen.getByRole("button", { name: "Discard" }).click()
    await settle()
    expect(cancelled).toBe(1)
  })

  test("Escape without changes closes at once", async () => {
    let cancelled = 0
    const { screen } = await mountInApp(() => (
      <RichTextEditor
        value={doc("Kept")}
        label="Description"
        onSave={() => undefined}
        onCancel={() => {
          cancelled += 1
        }}
      />
    ))
    const [editor] = textboxes(screen)
    editor?.commands.keyboardShortcut("Escape")
    await settle()
    expect(cancelled).toBe(1)
  })

  test("the slash menu is a listbox the editor names; the arrows move its option and Enter runs it", async () => {
    const { screen } = await mountInApp(() => (
      <RichTextEditor
        value={null}
        label="Description"
        onSave={() => undefined}
        onCancel={() => undefined}
      />
    ))
    const [editor] = textboxes(screen)
    if (editor === undefined) throw new Error("no editor")
    editor.commands.focus()
    typeInto(editor, "/")
    await settle()
    const list = screen.getByRole("listbox", { name: "Insert block" })
    const textbox = editor.view.dom
    expect(textbox.getAttribute("aria-controls")).toBe(list.id)
    expect(textbox.getAttribute("aria-expanded")).toBe("true")
    const first = textbox.getAttribute("aria-activedescendant")
    expect(document.getElementById(first ?? "")?.textContent).toBe("Heading 1")
    editor.view.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }))
    await settle()
    const second = textbox.getAttribute("aria-activedescendant")
    expect(document.getElementById(second ?? "")?.textContent).toBe("Heading 2")
    expect(document.getElementById(second ?? "")?.getAttribute("aria-selected")).toBe("true")
    editor.view.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    await settle()
    expect(editor.isActive("heading", { level: 2 })).toBe(true)
    expect(screen.queryByRole("listbox")).toBeNull()
    expect(textbox.hasAttribute("aria-activedescendant")).toBe(false)
  })
})

describe("opening and closing", () => {
  test("fifty opens and closes leave the page with the nodes it had", async () => {
    const [open, setOpen] = createSignal(false)
    await mountInApp(() => (
      <Show when={open()}>
        <RichTextEditor
          value={{
            type: "doc",
            content: [{ type: "paragraph", content: [{ type: "text", text: "Text" }] }],
          }}
          label="Description"
          onSave={() => undefined}
          onCancel={() => undefined}
        />
      </Show>
    ))
    const count = () => document.getElementsByTagName("*").length
    const cycle = async () => {
      setOpen(true)
      await settle()
      setOpen(false)
      await settle()
    }
    await cycle()
    const before = count()
    for (let round = 0; round < 50; round++) await cycle()
    expect(count()).toBe(before)
  })
})

describe("the pickers", () => {
  test("# and a number offers the project's task by keyboard; [[slug#number lists the project and its task", async () => {
    const projectId = "018f0000-0000-7000-8000-000000000001"
    let saves = 0
    const hit = {
      entityId: "018f0000-0000-7000-8000-000000000009",
      type: "task",
      title: "Picked target",
      url: "/p/eng/t/2",
      snippet: "",
      projectId,
      updatedAt: "2026-01-01T00:00:00.000Z",
    }
    const { screen } = await mountInApp(() => (
      <RichTextEditor
        value={null}
        label="Description"
        project={{ id: projectId, slug: "eng" }}
        onSave={() => {
          saves += 1
        }}
        onCancel={() => undefined}
      />
    ))
    serveApi((request) => {
      const path = request.url.pathname
      if (path.startsWith("/api/projects/at/")) return Response.json({ projectId, slug: "eng" })
      if (path === "/api/projects") return Response.json([])
      if (path === "/api/search") return Response.json({ hits: [hit], nextCursor: null })
      if (path === "/api/search/quick") return Response.json([hit])
      return undefined
    })
    const [editor] = textboxes(screen)
    if (editor === undefined) throw new Error("no editor")
    const enter = () =>
      editor.view.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    const active = () =>
      document.getElementById(editor.view.dom.getAttribute("aria-activedescendant") ?? "")
        ?.textContent
    editor.commands.focus()
    typeInto(editor, "Blocked by #2")
    await settle()
    expect(screen.getByRole("listbox", { name: "Tasks" }).textContent).toContain("Picked target")
    expect(active()).toContain("Picked target")
    enter()
    await settle()
    editor.commands.keyboardShortcut("Mod-Enter")
    await settle()
    // Saving right after a pick works: no picker is left holding the keys.
    expect(saves).toBe(1)
    typeInto(editor, "and [[eng#2")
    await settle()
    await settle()
    const links = screen.getByRole("listbox", { name: "Link" })
    const options = [...links.querySelectorAll("[role=option]")]
    expect(options.map((option) => option.textContent)).toEqual(["engProject", "Picked targetTask"])
    ;(options[1] as HTMLElement).click()
    await settle()
    // Both choices link the task: two wikilinks to its id.
    expect(JSON.stringify(editor.getJSON()).split(hit.entityId).length - 1).toBe(2)
  })
})
