import "../../../test/dom.ts"
import { afterEach, describe, expect, test } from "bun:test"
import { cleanup, renderHook } from "@testing-library/react"
// Loaded after dom.ts registers the Lingui macro mock; static imports evaluate too early.
const { useAnnounceResults } = await import("./announce-results.ts")
const { useAnnouncement } = await import("../../lib/announce.ts")

afterEach(cleanup)

const render = (filters: string, count: number | undefined, more = false) =>
  renderHook(
    (props: { filters: string; count: number | undefined; more: boolean }) => {
      useAnnounceResults(props.filters, props.count, props.more)
      return useAnnouncement()
    },
    { initialProps: { filters, count, more } },
  )

describe("useAnnounceResults", () => {
  test("says the count once the new filters' results are in, not on the first load", () => {
    const view = render("a", 7)
    const first = view.result.current.id
    view.rerender({ filters: "b", count: undefined, more: false })
    expect(view.result.current.id).toBe(first)
    view.rerender({ filters: "b", count: 3, more: false })
    expect(view.result.current.text).toBe("3 tasks match")
    view.rerender({ filters: "c", count: 0, more: false })
    expect(view.result.current.text).toBe("No tasks match these filters.")
  })

  test("a first page of a longer list says more can load", () => {
    const view = render("a", 7)
    view.rerender({ filters: "b", count: 50, more: true })
    expect(view.result.current.text).toBe("50 tasks shown, more can load")
  })
})
