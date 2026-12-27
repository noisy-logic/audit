import { afterEach } from "bun:test"
import { within } from "@testing-library/dom"
import userEvent from "@testing-library/user-event"
import type { JSX } from "solid-js"
import { render as mount } from "solid-js/web"

// Import this file first in every kit test: the root preload (scripts/test-dom-scope.ts) installs
// happy-dom for each file that imports it. Every render is disposed and removed after its test.
const mounted: Array<() => void> = []

// Kobalte keeps a closing popup mounted until its exit animation ends when the element's
// `animation-name` is not "none"; happy-dom computes "" without a stylesheet saying so.
const still = document.createElement("style")
still.textContent = "* { animation-name: none !important; }"

/** Disposes every render and empties the page; focus goes back to the page itself. */
export const cleanup = () => {
  for (const dispose of mounted.splice(0)) dispose()
  document.body.innerHTML = ""
  // happy-dom keeps a removed element as `activeElement`, and the next Tab would start from it.
  document.body.tabIndex = -1
  document.body.focus()
  document.body.removeAttribute("tabindex")
}

// Registered by the first test file that loads this module; `render` also cleans up, for the others.
afterEach(cleanup)

/**
 * Renders `ui` into a fresh container attached to the document and returns queries over the whole
 * body (popups render in portals) and a keyboard-and-pointer user.
 */
export const render = (ui: () => JSX.Element) => {
  cleanup()
  if (!still.isConnected) document.head.append(still)
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = mount(ui, container)
  mounted.push(() => {
    dispose()
    container.remove()
  })
  return { container, screen: within(document.body), user: userEvent.setup() }
}

/** Lets Kobalte finish what it schedules after an event (focus moves, presence, positioning). */
export const settle = () => new Promise((resolve) => setTimeout(resolve, 50))

/** The focused element. */
export const focused = () => document.activeElement

const describe = (element: Element | null | undefined) =>
  element
    ? `<${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ""} ${element.getAttribute("role") ?? ""} "${(element.getAttribute("aria-label") ?? element.textContent ?? "").slice(0, 40)}">`
    : "nothing"

/** Fails with both elements described (element diffs are huge) unless `element` has focus. */
export const expectFocus = (element: Element | null | undefined) => {
  if (element == null || document.activeElement !== element) {
    throw new Error(
      `expected focus on ${describe(element)}, found it on ${describe(document.activeElement)}`,
    )
  }
}
