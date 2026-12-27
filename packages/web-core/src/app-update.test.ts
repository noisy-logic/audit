import "../test/dom.ts"
import { afterEach, expect, test } from "bun:test"
import { setToaster, type Notice } from "./toast.ts"

// Dynamic: the Lingui macro mock in test/dom.ts must be installed before the import graph loads.
const { isChunkError, offerReloadOnStaleChunks } = await import("./app-update.ts")

const shown: Array<Notice> = []
setToaster((notice) => shown.push(notice))

afterEach(() => {
  shown.length = 0
})

test("a chunk missing after an update offers a reload once, and reloads only when asked", () => {
  let reloads = 0
  offerReloadOnStaleChunks(window, () => reloads++)
  window.dispatchEvent(new Event("vite:preloadError"))
  window.dispatchEvent(new Event("vite:preloadError"))
  expect(shown.map((notice) => notice.title)).toEqual(["A new version of the app is available."])
  expect(shown[0]?.duration).toBe(Number.POSITIVE_INFINITY)
  expect(reloads).toBe(0)
  expect(shown[0]?.action?.label).toBe("Reload")
  shown[0]?.action?.onClick()
  expect(reloads).toBe(1)
})

test("a failed import no longer looks like one to the router, which would reload the page", () => {
  offerReloadOnStaleChunks(window, () => {})
  const error = new TypeError("Failed to fetch dynamically imported module: /assets/calendar.js")
  const event = Object.assign(new Event("vite:preloadError"), { payload: error })
  window.dispatchEvent(event)
  // Vite throws the same object after the event; the router knows a failed import by this start.
  expect(error.message).not.toStartWith("Failed to fetch")
  expect(isChunkError(error)).toBe(true)
  expect(error.message).toContain("/assets/calendar.js")
})
