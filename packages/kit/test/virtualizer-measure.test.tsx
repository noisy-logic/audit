import "./dom.ts"
import { afterEach, beforeEach, expect, test } from "bun:test"
import { createSignal, For, onMount } from "solid-js"
import { render as mount } from "solid-js/web"
import type { Virtualizer } from "@tanstack/solid-virtual"
import { createVirtualRows } from "../src/virtualizer.ts"

const nextFrame = () => {
  const { promise, resolve } = Promise.withResolvers<void>()
  requestAnimationFrame(() => resolve())
  return promise
}

/**
 * happy-dom has no layout and its `ResizeObserver` never reports. This one reports what a test
 * says an element measures, as a browser does: in a batch, from the element itself, whatever the
 * DOM around it says by then.
 */
const watching = new Set<{ callback: ResizeObserverCallback; targets: Set<Element> }>()
class TestResizeObserver {
  readonly #own: { callback: ResizeObserverCallback; targets: Set<Element> }
  constructor(callback: ResizeObserverCallback) {
    this.#own = { callback, targets: new Set() }
    watching.add(this.#own)
  }
  observe(target: Element) {
    this.#own.targets.add(target)
  }
  unobserve(target: Element) {
    this.#own.targets.delete(target)
  }
  disconnect() {
    this.#own.targets.clear()
    watching.delete(this.#own)
  }
}
/** Reports these heights for the rows drawing these keys, in one batch. */
const report = (heights: Readonly<Record<string, number>>) => {
  for (const { callback, targets } of watching) {
    const entries = [...targets].flatMap((target) => {
      const height = heights[(target as HTMLElement).dataset["key"] ?? ""]
      return height === undefined
        ? []
        : [
            {
              target,
              borderBoxSize: [{ blockSize: height, inlineSize: 300 }],
              contentRect: { height },
            } as unknown as ResizeObserverEntry,
          ]
    })
    if (entries.length > 0) callback(entries, {} as ResizeObserver)
  }
}

const original = globalThis.ResizeObserver
const clientHeight =
  Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight") ??
  Object.getOwnPropertyDescriptor(Element.prototype, "clientHeight")
beforeEach(() => {
  globalThis.ResizeObserver = TestResizeObserver as unknown as typeof ResizeObserver
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get(this: Element) {
      return this.isConnected ? 200 : 0
    },
  })
})
afterEach(() => {
  globalThis.ResizeObserver = original
  watching.clear()
  if (clientHeight !== undefined)
    Object.defineProperty(HTMLElement.prototype, "clientHeight", clientHeight)
})

/** A list of rows keyed by `keys`, each 40 px until measured; `steady` as the chat uses it. */
const list = (initial: ReadonlyArray<string>) => {
  const [keys, setKeys] = createSignal(initial)
  let instance!: Virtualizer<HTMLElement, Element>
  let scroller!: HTMLElement
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = mount(() => {
    const [element, setElement] = createSignal<HTMLElement>()
    const rows = createVirtualRows<HTMLElement>({
      get count() {
        return keys().length
      },
      getScrollElement: () => element() ?? null,
      estimateSize: () => 40,
      get getItemKey() {
        const now = keys()
        return (index: number) => now[index] ?? index
      },
      overscan: 50,
      steady: true,
    })
    instance = rows.instance
    // Once in the document: a detached element has no height, and the list would draw nothing.
    onMount(() => setElement(scroller))
    return (
      <section ref={(section) => (scroller = section)}>
        <For each={rows.rows().map((row) => String(row.key))}>
          {(key) => <div data-key={key} ref={(row) => rows.measure(row, key)} />}
        </For>
      </section>
    )
  }, container)
  /** Where each row starts and ends, by key, in the order the list has them. */
  const layout = () =>
    instance.getVirtualItems().map((item) => ({ key: item.key, start: item.start, end: item.end }))
  return { setKeys, layout, scroller: () => scroller, instance: () => instance, dispose }
}

test("a height goes to the row measured, while rows land before it and the order moves", async () => {
  const rows = list(["c", "d", "e"])
  await nextFrame()
  report({ c: 120, d: 30, e: 75 })
  // An older page lands above, and the drawn rows report again before the DOM settles.
  rows.setKeys(["a", "b", "c", "d", "e"])
  report({ c: 120, d: 30, e: 75 })
  report({ a: 60, b: 20 })
  expect(rows.layout()).toEqual([
    { key: "a", start: 0, end: 60 },
    { key: "b", start: 60, end: 80 },
    { key: "c", start: 80, end: 200 },
    { key: "d", start: 200, end: 230 },
    { key: "e", start: 230, end: 305 },
  ])
  // A move keeps each height with its row: no row starts inside the one above it.
  rows.setKeys(["e", "a", "d", "b", "c"])
  report({ e: 75, a: 60, d: 30 })
  const moved = rows.layout()
  expect(moved.map((row) => row.end - row.start)).toEqual([75, 60, 30, 20, 120])
  for (const [index, row] of moved.entries())
    expect(row.start).toBe(index === 0 ? 0 : (moved[index - 1]?.end ?? Number.NaN))
  rows.dispose()
})

test("a row above the view that grows moves the scroll by as much, scrolling either way", async () => {
  const keys = Array.from({ length: 30 }, (_, index) => `m${index}`)
  const rows = list(keys)
  await nextFrame()
  report(Object.fromEntries(keys.map((key) => [key, 40])))
  const scroller = rows.scroller()
  const read = () => rows.layout().find((row) => row.key === "m12")?.start ?? Number.NaN
  for (const [top, direction] of [
    [400, "down"],
    [300, "up"],
  ] as const) {
    scroller.scrollTop = top
    scroller.dispatchEvent(new Event("scroll"))
    await nextFrame()
    expect(rows.instance().scrollDirection).toBe(direction === "down" ? "forward" : "backward")
    const before = read() - scroller.scrollTop
    // A picture loads in m2, far above the view; then m7, whose top is above it too.
    report({ m2: 40 + 180 })
    report({ m7: 40 + 25 })
    expect(read() - scroller.scrollTop).toBe(before)
    report({ m2: 40, m7: 40 })
  }
  rows.dispose()
})
