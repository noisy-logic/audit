import "../../test/dom.ts"
import { afterEach, expect, test } from "bun:test"
import { act, cleanup, render, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { ThemeProvider } from "@audit/ui/theme.tsx"
import { Toaster } from "@audit/ui/toaster.tsx"

// Dynamic: the Lingui macro mock in test/dom.ts must be installed before the import graph loads.
const { isChunkError, offerReloadOnStaleChunks } = await import("./app-update.ts")

afterEach(cleanup)

test("a chunk missing after an update offers a reload once, and reloads only when asked", async () => {
  render(
    <ThemeProvider defaultTheme="light">
      <Toaster />
    </ThemeProvider>,
  )
  let reloads = 0
  offerReloadOnStaleChunks(window, () => reloads++)
  act(() => {
    window.dispatchEvent(new Event("vite:preloadError"))
    window.dispatchEvent(new Event("vite:preloadError"))
  })
  expect(
    await within(document.body).findAllByText("A new version of the app is available."),
  ).toHaveLength(1)
  expect(reloads).toBe(0)
  await userEvent.click(within(document.body).getByRole("button", { name: "Reload" }))
  expect(reloads).toBe(1)
})

test("a failed import no longer looks like one to the router, which would reload the page", () => {
  offerReloadOnStaleChunks(window, () => {})
  const error = new TypeError("Failed to fetch dynamically imported module: /assets/calendar.js")
  const event = Object.assign(new Event("vite:preloadError"), { payload: error })
  act(() => {
    window.dispatchEvent(event)
  })
  // Vite throws the same object after the event; the router knows a failed import by this start.
  expect(error.message).not.toStartWith("Failed to fetch")
  expect(isChunkError(error)).toBe(true)
  expect(error.message).toContain("/assets/calendar.js")
})
