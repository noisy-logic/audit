/**
 * An installed component inside the text, through the block host its runtime provides: its block
 * drawn in a live doc and in read-only text, its slash command inserting its block, the source
 * shown again once it is turned off, and nothing drawn in a workspace without components.
 */
import "../../../packages/web-core/test/dom.ts"
import { afterEach, describe, expect, test } from "bun:test"
import type { EnabledComponent } from "@audit/domain/components/schema"
import type { HocuspocusProvider } from "@hocuspocus/provider"
import { QueryClient, QueryClientProvider } from "@tanstack/solid-query"
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/solid-router"
import type { JSX } from "solid-js"
import { Awareness } from "y-protocols/awareness"
import * as Y from "yjs"
import { render, settle } from "../../../packages/kit/test/dom.ts"
import { editorOf, typeInto } from "../../../packages/web-core/test/editor.ts"
import { serveApi } from "../../../packages/web-core/test/api.ts"
import {
  provideComponentBlockHost,
  type ComponentBlockHost,
} from "@audit/web-core/editor/component-host"
import { setKnownComponents } from "@audit/web-core/extensions/known"
import { registerFeatureSlashCommands } from "@audit/web-core/extensions/slash-commands"
import { CollabEditor } from "../src/editor/collab-editor.tsx"
import { RichTextView } from "../src/editor/rich-text-view.tsx"

const probe: EnabledComponent = {
  id: "probe",
  version: "1.0.0",
  name: "Probe",
  contributes: { docBlocks: [{ type: "note", title: "Probe note" }] },
  permissionsPolicy: [],
  web: "/components/probe/abc/web.js",
  style: null,
  availability: null,
}

/** A runtime's host whose blocks show their source in a box marked as the probe's. */
const probeHost = (): ComponentBlockHost => ({
  webStatus: () => "ready",
  loadWeb: () => undefined,
  onWebChange: () => () => undefined,
  mount: (element, block) => {
    element.dataset["testid"] = "probe-block"
    element.textContent = `Probe block: ${block.source.trim()}`
  },
  unmount: (element) => {
    element.textContent = ""
  },
})

const undo: Array<() => void> = []
afterEach(() => {
  for (const step of undo.splice(0)) step()
  setKnownComponents([])
})

/** A workspace with the probe turned on: its runtime provides the host and registers its command. */
const turnOn = () => {
  undo.push(provideComponentBlockHost(probeHost()))
  undo.push(
    registerFeatureSlashCommands([
      {
        key: "probe:insert-note",
        title: () => "Probe note",
        keywords: ["probe"],
        markdown: async () => "```probe.note\nhello from the probe\n```",
      },
    ]),
  )
  setKnownComponents([probe])
}

const mount = async (ui: () => JSX.Element) => {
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

const liveDoc = () => {
  const ydoc = new Y.Doc()
  const provider = {
    isSynced: true,
    awareness: new Awareness(ydoc),
    on: () => undefined,
    off: () => undefined,
  } as unknown as HocuspocusProvider
  return (
    <CollabEditor
      label="Document content"
      editable
      source={{ ydoc, provider, user: { name: "Ada", color: "var(--chart-1)" } }}
    />
  )
}

const fence = {
  type: "doc",
  content: [
    {
      type: "codeBlock",
      attrs: { language: "probe.note" },
      content: [{ type: "text", text: "hello from the probe" }],
    },
  ],
}

const blocks = () => document.querySelectorAll("[data-testid=probe-block]")

describe("a component's doc block", () => {
  test("its slash command inserts its block, which the live doc draws", async () => {
    turnOn()
    const { screen } = await mount(liveDoc)
    const editor = editorOf(screen.getByRole("textbox"))
    editor.commands.focus()
    await settle()
    typeInto(editor, "/probe")
    await settle()
    const option = screen.getByRole("option", { name: "Probe note" })
    option.click()
    await settle()
    await settle()
    expect(editor.getJSON().content?.[0]).toMatchObject({
      type: "codeBlock",
      attrs: { language: "probe.note" },
    })
    expect(blocks()[0]?.textContent).toBe("Probe block: hello from the probe")
  })

  test("read-only text draws it; turned off, the fence's source shows", async () => {
    turnOn()
    const { screen } = await mount(() => <RichTextView doc={fence} variant="doc" />)
    expect(blocks()[0]?.textContent).toBe("Probe block: hello from the probe")
    setKnownComponents([])
    await settle()
    expect(blocks()).toHaveLength(0)
    expect(screen.getByText("hello from the probe")).toBeTruthy()
  })

  test("without components the source shows and no command is offered", async () => {
    const { screen } = await mount(() => <RichTextView doc={fence} variant="doc" />)
    expect(blocks()).toHaveLength(0)
    expect(screen.getByText("hello from the probe")).toBeTruthy()

    const live = await mount(liveDoc)
    const editor = editorOf(live.screen.getAllByRole("textbox").at(-1) as HTMLElement)
    editor.commands.focus()
    await settle()
    typeInto(editor, "/probe")
    await settle()
    expect(live.screen.queryByRole("option", { name: "Probe note" })).toBeNull()
  })
})
