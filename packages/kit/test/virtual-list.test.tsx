import "./dom.ts"
import { afterEach, beforeEach, expect, test } from "bun:test"
import { render as mount } from "solid-js/web"
import { VirtualList } from "../src/virtual-list.tsx"

const nextFrame = () => {
  const { promise, resolve } = Promise.withResolvers<void>()
  requestAnimationFrame(() => resolve())
  return promise
}

/**
 * happy-dom's `ResizeObserver` never reports. This one does what a browser does: on each frame, it
 * reports every element it watches that is in the document, once, and again after it moved in. It
 * rests while it watches nothing: some code stops watching without disconnecting, and frames asked
 * for past the end of this file run in the next one, which may have no document.
 */
class FrameResizeObserver {
  readonly #targets = new Set<Element>()
  readonly #reported = new Set<Element>()
  #waiting = false
  constructor(readonly callback: ResizeObserverCallback) {}
  #nextFrame() {
    if (this.#waiting || this.#targets.size === 0) return
    this.#waiting = true
    requestAnimationFrame(() => {
      this.#waiting = false
      const entries = [...this.#targets]
        .filter((target) => target.isConnected && !this.#reported.has(target))
        .map((target) => {
          this.#reported.add(target)
          return { target, contentRect: target.getBoundingClientRect() } as ResizeObserverEntry
        })
      if (entries.length > 0) this.callback(entries, this as unknown as ResizeObserver)
      this.#nextFrame()
    })
  }
  observe(target: Element) {
    this.#targets.add(target)
    this.#nextFrame()
  }
  unobserve(target: Element) {
    this.#targets.delete(target)
  }
  disconnect() {
    this.#targets.clear()
  }
}

const original = globalThis.ResizeObserver
const clientHeight =
  Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight") ??
  Object.getOwnPropertyDescriptor(Element.prototype, "clientHeight")
beforeEach(() => {
  globalThis.ResizeObserver = FrameResizeObserver as unknown as typeof ResizeObserver
  // Without layout every element is 0 px tall; an attached scroll area has a height in a browser.
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get(this: Element) {
      return this.isConnected ? 400 : 0
    },
  })
})
afterEach(() => {
  globalThis.ResizeObserver = original
  if (clientHeight !== undefined)
    Object.defineProperty(HTMLElement.prototype, "clientHeight", clientHeight)
})

test("a list drawn before it is in the document shows its rows once it is attached", async () => {
  // Built in a document without a window, as Solid builds from its templates before inserting.
  const container = document.implementation.createHTMLDocument("").createElement("div")
  const items = Array.from({ length: 500 }, (_, index) => `Event ${index}`)
  const dispose = mount(
    () => (
      <VirtualList items={items} label="Audit events">
        {(item) => <span>{item}</span>}
      </VirtualList>
    ),
    container,
  )
  // Several frames out of the document, as under a Suspense boundary still waiting.
  for (let frame = 0; frame < 4; frame++) await nextFrame()
  expect(container.querySelectorAll("li")).toHaveLength(0)
  document.body.append(container)
  for (let frame = 0; frame < 3; frame++) await nextFrame()
  expect(container.querySelectorAll("li").length).toBeGreaterThan(0)
  dispose()
  container.remove()
})
