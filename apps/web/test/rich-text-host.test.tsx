/**
 * The app's rich text offered to components (`context.richText`): a component draws the editor and
 * the reader with no editor code of its own, under the owner of its place, and gets what is typed.
 */
import "../../../packages/web-core/test/dom.ts"
import { expect, test } from "bun:test"
import { QueryClient, QueryClientProvider } from "@tanstack/solid-query"
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/solid-router"
import { getOwner, onCleanup, onMount } from "solid-js"
import { render, settle } from "../../../packages/kit/test/dom.ts"
import { serveApi } from "../../../packages/web-core/test/api.ts"
import { editorOf, typeInto } from "../../../packages/web-core/test/editor.ts"
import { richTextHost } from "../src/components/rich-text-host.tsx"

const doc = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
})

/** Waits until the lazily loaded editor or reader has drawn. */
const until = async (found: () => unknown) => {
  for (let turn = 0; turn < 100 && !found(); turn++) await settle()
}

test("a component draws the app's reader and editor, and hears each change", async () => {
  serveApi(() => undefined)
  const host = richTextHost(() => null)
  const changes: Array<unknown> = []
  const reader = document.createElement("div")
  const editor = document.createElement("div")
  // As a component does it: from its own code, under its place's owner.
  const Place = () => {
    const owner = getOwner()
    onMount(() => {
      expect(owner).not.toBeNull()
      const view = host.view(reader, { value: doc("Agenda for Monday") })
      const edit = host.edit(editor, {
        value: doc("Notes"),
        label: "Description",
        onChange: (value) => changes.push(value),
      })
      onCleanup(() => {
        view.unmount()
        edit.unmount()
      })
    })
    return (
      <>
        {reader}
        {editor}
      </>
    )
  }
  const router = createRouter({
    routeTree: createRootRoute({ component: Place }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  })
  render(() => (
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  ))
  await until(() => reader.textContent?.includes("Agenda for Monday"))
  expect(reader.textContent).toContain("Agenda for Monday")
  await until(() => editor.querySelector("[role=textbox]"))
  const textbox = editor.querySelector<HTMLElement>("[role=textbox]")
  expect(textbox?.getAttribute("aria-label")).toBe("Description")
  // The caret starts at the beginning of the text.
  typeInto(editorOf(textbox!), "!")
  expect(JSON.stringify(changes.at(-1))).toContain("!Notes")
  // Replaced with its place: nothing of the editor is left behind.
  render(() => null)
  expect(editor.childElementCount).toBe(0)
})
