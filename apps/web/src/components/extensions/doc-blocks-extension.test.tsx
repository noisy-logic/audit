import "../../../test/dom.ts"
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test"
import { act, cleanup, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { Editor } from "@tiptap/core"
import StarterKit from "@tiptap/starter-kit"
import type { EnabledComponent } from "@audit/domain/components/schema"
import type { Me } from "@audit/domain/identity/schema"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { componentsKey } from "@audit/web-core/extensions/enabled"
import { setKnownComponents } from "@audit/web-core/extensions/known"
import { sessionQuery } from "@audit/web-core/queries"
import { renderWithProviders } from "../../../test/render.tsx"

const { ComponentBlocks } = await import("./doc-blocks-extension.ts")
const { DocBlockPortals } = await import("./doc-block-portals.tsx")
const { loadComponentWeb } = await import("./loader.ts")

const page = () => within(document.body)
const me = { userId: "u_1", displayName: "Olivia", role: "owner", timezone: "UTC" } as unknown as Me

let dir: string
let editor: Editor | undefined

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "component-blocks-"))
})
afterAll(() => rm(dir, { recursive: true, force: true }))
afterEach(() => {
  editor?.destroy()
  editor = undefined
  setKnownComponents([])
  cleanup()
})

const blocks = async (): Promise<EnabledComponent> => {
  const web = join(dir, "web.js")
  await writeFile(
    web,
    `const { createElement: h } = globalThis.__auditComponentRuntime.modules["react"]
export default {
  docBlocks: {
    card: ({ source, editable, onChange }) =>
      h("div", { "data-testid": "card" }, "card: " + source.trim(),
        editable ? h("button", { onClick: () => onChange(source.trim() + "!\\n") }, "Shout") : null),
  },
}`,
  )
  return {
    id: "t",
    version: "1.0.0",
    name: "Tester",
    contributes: { docBlocks: [{ type: "card", title: "Card" }] },
    permissionsPolicy: [],
    web,
    style: null,
  }
}

const doc = (language: string, text: string) => ({
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "Before" }] },
    { type: "codeBlock", attrs: { language }, content: [{ type: "text", text }] },
  ],
})

const codeText = () => editor?.state.doc.child(1).textContent

test("a block renders through its component, and its change rewrites only the fence's text", async () => {
  const component = await blocks()
  await renderWithProviders(<DocBlockPortals />, {
    seed: (queryClient) => {
      queryClient.setQueryData(sessionQuery.queryKey, me)
      queryClient.setQueryData(componentsKey, [component])
    },
  })
  await loadComponentWeb(component)
  setKnownComponents([component])
  const element = document.createElement("div")
  document.body.append(element)
  act(() => {
    editor = new Editor({
      element,
      extensions: [StarterKit, ComponentBlocks],
      content: doc("t.card", "hello"),
    })
  })

  const card = await page().findByTestId("card")
  expect(card.textContent).toContain("card: hello")
  // The source is hidden while the block shows, not removed.
  expect(element.querySelector("pre")?.classList.contains("hidden")).toBe(true)
  await userEvent.click(within(card).getByRole("button", { name: "Shout" }))
  await waitFor(() => expect(codeText()).toBe("hello!\n"))
  expect(editor?.state.doc.child(1).attrs["language"]).toBe("t.card")

  // Turned off: the source shows again, unchanged.
  act(() => setKnownComponents([]))
  await waitFor(() => expect(page().queryByTestId("card")).toBeNull())
  expect(element.querySelector("pre")?.classList.contains("hidden")).toBe(false)
  expect(codeText()).toBe("hello!\n")
})

test("a fence of a component that is not enabled stays code", async () => {
  const element = document.createElement("div")
  document.body.append(element)
  setKnownComponents([await blocks()])
  act(() => {
    editor = new Editor({
      element,
      extensions: [StarterKit, ComponentBlocks],
      content: doc("other.card", "x"),
    })
  })
  expect(element.querySelector("pre")?.classList.contains("hidden")).toBe(false)
  expect(element.querySelector(".component-block")).toBeNull()
})

test("a block that changes its fence keeps its element and state, and shows the new source", async () => {
  const web = join(dir, "stateful.js")
  await writeFile(
    web,
    `const { createElement: h, useState } = globalThis.__auditComponentRuntime.modules["react"]
export default {
  docBlocks: {
    card: ({ source, onChange }) => {
      const [count, setCount] = useState(0)
      return h("div", { "data-testid": "card" }, "card: " + source.trim() + " count: " + count,
        h("button", { onClick: () => setCount(count + 1) }, "Count"),
        h("button", { onClick: () => onChange(source.trim() + "!\\n") }, "Shout"))
    },
  },
}`,
  )
  const component: EnabledComponent = { ...(await blocks()), web }
  await renderWithProviders(<DocBlockPortals />, {
    seed: (queryClient) => {
      queryClient.setQueryData(sessionQuery.queryKey, me)
      queryClient.setQueryData(componentsKey, [component])
    },
  })
  await loadComponentWeb(component)
  setKnownComponents([component])
  const element = document.createElement("div")
  document.body.append(element)
  act(() => {
    editor = new Editor({
      element,
      extensions: [StarterKit, ComponentBlocks],
      content: doc("t.card", "hello"),
    })
  })

  const card = await page().findByTestId("card")
  await userEvent.click(within(card).getByRole("button", { name: "Count" }))
  await waitFor(() => expect(card.textContent).toContain("count: 1"))
  await userEvent.click(within(card).getByRole("button", { name: "Shout" }))
  await waitFor(() => expect(codeText()).toBe("hello!\n"))
  await waitFor(() => expect(page().getByTestId("card").textContent).toContain("card: hello!"))
  expect(page().getByTestId("card")).toBe(card)
  expect(card.textContent).toContain("count: 1")
})

test("without a component that draws doc blocks, the plugin does not walk the doc", async () => {
  const quiet: EnabledComponent = { ...(await blocks()), contributes: {} }
  setKnownComponents([quiet])
  const walks = (extensions: Editor["options"]["extensions"]) => {
    const element = document.createElement("div")
    document.body.append(element)
    const subject = new Editor({ element, extensions, content: doc("t.card", "hello") })
    const original = subject.state.doc.constructor.prototype.descendants
    let calls = 0
    subject.state.doc.constructor.prototype.descendants = function (
      this: unknown,
      ...args: unknown[]
    ) {
      calls++
      return original.apply(this, args)
    }
    try {
      for (const char of "typing") subject.commands.insertContentAt(1, char)
    } finally {
      subject.state.doc.constructor.prototype.descendants = original
      subject.destroy()
    }
    return calls
  }
  expect(walks([StarterKit, ComponentBlocks])).toBe(walks([StarterKit]))
})
