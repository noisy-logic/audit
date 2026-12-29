import "./dom.ts"
import { afterEach, beforeEach, expect, test } from "bun:test"
import { createSignal, For } from "solid-js"
import { insert, render as mount } from "solid-js/web"
import { createVirtualRows } from "../src/virtualizer.ts"

const nextFrame = () => {
  const { promise, resolve } = Promise.withResolvers<void>()
  requestAnimationFrame(() => resolve())
  return promise
}

/** A `ResizeObserver` that reports each watched element once it is in the document, as a browser. */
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

test("rows loaded after the scroller was handed over, before it was in the document, are drawn", async () => {
  const container = document.createElement("div")
  const [count, setCount] = createSignal(0)
  const dispose = mount(() => {
    // A plain ref hands the scroller over at once, as Solid builds it: cloned from a template, in
    // a document without a window, until it is inserted.
    const scroller = document.implementation.createHTMLDocument("").createElement("div")
    expect(scroller.ownerDocument.defaultView).toBeNull()
    const virtual = createVirtualRows<HTMLDivElement>({
      get count() {
        return count()
      },
      getScrollElement: () => scroller,
      estimateSize: () => 34,
      overscan: 4,
    })
    insert(scroller, () => <For each={virtual.rows()}>{(row) => <p>Row {row.index}</p>}</For>)
    return scroller
  }, container)
  document.body.append(container)
  for (let frame = 0; frame < 3; frame++) await nextFrame()
  expect(container.querySelectorAll("p")).toHaveLength(0)

  // The data arrives later, as the docs tree does.
  setCount(200)
  await nextFrame()
  const drawn = container.querySelectorAll("p").length
  expect(drawn).toBeGreaterThan(0)
  expect(drawn).toBeLessThan(200)
  dispose()
  container.remove()
})

test("a scroller kept in a plain variable, set by its ref, is found", async () => {
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = mount(() => {
    let scroller: HTMLDivElement | undefined
    const virtual = createVirtualRows<HTMLDivElement>({
      count: 200,
      getScrollElement: () => scroller ?? null,
      estimateSize: () => 34,
      overscan: 4,
    })
    return (
      <div ref={(element) => (scroller = element)}>
        <For each={virtual.rows()}>{(row) => <p>Row {row.index}</p>}</For>
      </div>
    )
  }, container)
  for (let frame = 0; frame < 3; frame++) await nextFrame()
  expect(container.querySelectorAll("p").length).toBeGreaterThan(0)
  dispose()
  container.remove()
})
