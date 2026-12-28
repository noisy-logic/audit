/**
 * Notices a part of the page that a `Suspense` takes off and puts back: a query read before its
 * first answer suspends the nearest boundary above the reader, which removes everything inside it
 * and inserts the same nodes again when the answer is in. The person sees a flash, the focus
 * falls to `<body>`, scroll positions and open menus are lost.
 *
 * `watchSuspends(page)` before the first navigation; `takeSuspends(page)` returns (and forgets)
 * each element larger than 40 × 40 px, or holding the focus, that left the page and came back as
 * the same node within two seconds. A list that reorders moves its rows with `insertBefore`,
 * which removes nothing, and a `Show` that turns true again builds new nodes, so neither counts.
 */
import type { Page } from "@playwright/test"

export interface Suspend {
  /** What left: tag, classes, label or first words. */
  readonly element: string
  readonly width: number
  readonly height: number
  /** Whether the focus was inside it when it left. */
  readonly focused: boolean
  /** How long it was away, in ms. */
  readonly away: number
  /** Where it was taken off: the script frames of the removal, innermost first. */
  readonly stack: string
}

/** Runs in the page before its scripts, sent there as one function: its helpers stay inside. */
const install = () => {
  interface Gone {
    readonly at: number
    readonly element: string
    readonly width: number
    readonly height: number
    readonly focused: boolean
    readonly stack: string
  }
  const gone = new WeakMap<Element, Gone>()
  const found: Suspend[] = []
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- runs in the page
  const describe = (element: Element) => {
    const label =
      element.getAttribute("aria-label") ??
      element.getAttribute("data-testid") ??
      (element.textContent ?? "").trim().replaceAll(/\s+/g, " ").slice(0, 60)
    return `${element.tagName.toLowerCase()}.${String(element.className).trim().split(/\s+/).slice(0, 3).join(".")} "${label}"`
  }
  const leaving = (node: Node | null | undefined) => {
    if (!(node instanceof Element) || !node.isConnected) return
    const active = document.activeElement
    const focused = active !== null && active !== document.body && node.contains(active)
    // An empty box (a frame whose content already left) shows nothing going and coming.
    if (!focused && node.childElementCount === 0 && (node.textContent ?? "").trim() === "") return
    const { width, height } = node.getBoundingClientRect()
    if (!focused && (width <= 40 || height <= 40)) return
    gone.set(node, {
      at: performance.now(),
      element: describe(node),
      width: Math.round(width),
      height: Math.round(height),
      focused,
      stack: (new Error().stack ?? "")
        .split("\n")
        .slice(3, 15)
        .map((line) => line.trim().replace(/^at /, "").replace(location.origin, ""))
        .join(" < "),
    })
  }
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- runs in the page
  const wrap = <T extends object>(
    proto: T,
    key: keyof T,
    removed: (self: Node, args: unknown[]) => void,
  ) => {
    const original = proto[key] as (...args: unknown[]) => unknown
    Object.defineProperty(proto, key, {
      configurable: true,
      writable: true,
      value: function (this: Node, ...args: unknown[]) {
        removed(this, args)
        return original.apply(this, args)
      },
    })
  }
  const children = (self: Node) => {
    for (const child of Array.from(self.childNodes)) leaving(child)
  }
  wrap(Node.prototype, "removeChild", (_, args) => leaving(args[0] as Node))
  wrap(Node.prototype, "replaceChild", (_, args) => leaving(args[1] as Node))
  wrap(Element.prototype, "remove", (self) => leaving(self))
  wrap(Element.prototype, "replaceWith", (self) => leaving(self))
  wrap(Element.prototype, "replaceChildren", children)
  // Solid empties a parent whose children all go at once with `textContent = ""`.
  const text = Object.getOwnPropertyDescriptor(Node.prototype, "textContent")!
  Object.defineProperty(Node.prototype, "textContent", {
    ...text,
    set(this: Node, value: string | null) {
      if (this instanceof Element) children(this)
      text.set!.call(this, value)
    },
  })
  new MutationObserver((records) => {
    const now = performance.now()
    for (const record of records)
      for (const node of Array.from(record.addedNodes)) {
        if (!(node instanceof Element)) continue
        const left = gone.get(node)
        if (left === undefined) continue
        gone.delete(node)
        if (now - left.at <= 2000) found.push({ ...left, away: Math.round(now - left.at) })
      }
  }).observe(document, { childList: true, subtree: true })
  Object.defineProperty(window, "__suspends", { value: found })
}

export const watchSuspends = (page: Page) => page.addInitScript(install)

export const takeSuspends = (page: Page) =>
  page.evaluate((): Suspend[] => Reflect.get(window, "__suspends").splice(0))
