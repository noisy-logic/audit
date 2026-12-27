import "../../../test/dom.ts"
import { afterEach, describe, expect, test } from "bun:test"
import { act, cleanup, render, within } from "@testing-library/react"
import { reportServerReachable } from "@audit/web-core/connection"
// Loaded after dom.ts registers the Lingui macro mock.
const { ConnectionNotice } = await import("./connection-notice.tsx")
const { LiveAnnouncer } = await import("./live-announcer.tsx")

afterEach(() => {
  act(() => reportServerReachable(true))
  cleanup()
})

describe("ConnectionNotice", () => {
  test("says when the app is offline and when it is back, announcing each once", () => {
    render(
      <>
        <ConnectionNotice />
        <LiveAnnouncer />
      </>,
    )
    const page = within(document.body)
    expect(page.queryByText(/offline/)).toBeNull()
    act(() => reportServerReachable(false))
    expect(page.getByRole("status").textContent).toContain("You are offline")
    expect(document.querySelector("[data-connection=offline]")).not.toBeNull()
    act(() => reportServerReachable(true))
    expect(page.getByRole("status").textContent).toBe("Back online.")
    expect(document.querySelector("[data-connection=back]")).not.toBeNull()
  })
})
