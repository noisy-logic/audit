import "../../test/dom.ts"
import { afterEach, expect, test } from "bun:test"
import { Editor } from "@tiptap/core"
import StarterKit from "@tiptap/starter-kit"
import type { EnabledComponent } from "@audit/domain/components/schema"
import { setKnownComponents } from "../extensions/known.ts"
import { createComponentBlocks } from "./component-blocks.ts"
import type { ComponentBlockHost, DocBlockMount, WebStatus } from "./component-host.ts"

const component: EnabledComponent = {
  id: "t",
  version: "1.0.0",
  name: "Tester",
  contributes: { docBlocks: [{ type: "card", title: "Card" }] },
  permissionsPolicy: [],
  web: "/components/t/abc/web.js",
  style: null,
  availability: null,
}

/** A host whose module is `status`, rendering a block as its source and a counter of mounts. */
const fakeHost = (status: WebStatus) => {
  const listeners = new Set<() => void>()
  const shown = new Map<HTMLElement, DocBlockMount>()
  const host: ComponentBlockHost & { status: WebStatus; loads: number } = {
    status,
    loads: 0,
    webStatus: () => host.status,
    loadWeb: () => {
      host.loads++
    },
    onWebChange: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    mount: (element, block) => {
      shown.set(element, block)
      element.textContent = `card: ${block.source.trim()}`
    },
    unmount: (element) => {
      shown.delete(element)
    },
  }
  const ready = () => {
    host.status = "ready"
    for (const listener of listeners) listener()
  }
  return { host, shown, ready }
}

let editor: Editor | undefined

afterEach(() => {
  editor?.destroy()
  editor = undefined
  setKnownComponents([])
})

const open = (host: ComponentBlockHost, language: string, text: string) => {
  const element = document.createElement("div")
  document.body.append(element)
  editor = new Editor({
    element,
    extensions: [StarterKit, createComponentBlocks(host)],
    content: {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Before" }] },
        { type: "codeBlock", attrs: { language }, content: [{ type: "text", text }] },
      ],
    },
  })
  return element
}

const codeText = () => editor?.state.doc.child(1).textContent

test("a block renders through its component, and its change rewrites only the fence's text", () => {
  const { host, shown } = fakeHost("ready")
  setKnownComponents([component])
  const element = open(host, "t.card", "hello")

  const block = element.querySelector<HTMLElement>(".component-block")
  expect(block?.textContent).toBe("card: hello")
  // The source is hidden while the block shows, not removed.
  expect(element.querySelector("pre")?.classList.contains("hidden")).toBe(true)
  shown.get(block!)?.onChange("hello!\n")
  expect(codeText()).toBe("hello!\n")
  expect(editor?.state.doc.child(1).attrs["language"]).toBe("t.card")
  // The same element gets the new source: the block keeps its state.
  expect(element.querySelector(".component-block")).toBe(block)
  expect(block?.textContent).toBe("card: hello!")

  // Turned off: the source shows again, unchanged, and the block is unmounted.
  setKnownComponents([])
  expect(element.querySelector(".component-block")).toBeNull()
  expect(shown.size).toBe(0)
  expect(element.querySelector("pre")?.classList.contains("hidden")).toBe(false)
  expect(codeText()).toBe("hello!\n")
})

test("the source shows while the module loads, and the block once it is ready", async () => {
  const { host, ready } = fakeHost("loading")
  setKnownComponents([component])
  const element = open(host, "t.card", "hello")
  expect(element.querySelector(".component-block")).toBeNull()
  await Promise.resolve()
  expect(host.loads).toBeGreaterThan(0)
  ready()
  expect(element.querySelector(".component-block")?.textContent).toBe("card: hello")
})

test("a fence of a component that is not enabled, or failed, stays code", () => {
  setKnownComponents([component])
  const other = open(fakeHost("ready").host, "other.card", "x")
  expect(other.querySelector("pre")?.classList.contains("hidden")).toBe(false)
  expect(other.querySelector(".component-block")).toBeNull()
  editor?.destroy()
  const failed = open(fakeHost("failed").host, "t.card", "x")
  expect(failed.querySelector(".component-block")).toBeNull()
})

test("a read-only editor never rewrites the fence", () => {
  const { host, shown } = fakeHost("ready")
  setKnownComponents([component])
  const element = open(host, "t.card", "hello")
  editor?.setEditable(false)
  const block = element.querySelector<HTMLElement>(".component-block")
  expect(shown.get(block!)?.editable).toBe(false)
  shown.get(block!)?.onChange("changed")
  expect(codeText()).toBe("hello")
})
