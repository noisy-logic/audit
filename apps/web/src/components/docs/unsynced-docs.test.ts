import "../../../test/dom.ts"
import { afterEach, describe, expect, test } from "bun:test"
import { discardUnsynced, setUnsynced, unsyncedDocCount } from "./unsynced-docs.ts"

/** Whether leaving the page now would ask first. */
const asks = () => {
  const event = new Event("beforeunload", { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}

afterEach(discardUnsynced)

describe("leaving with edits only this tab holds", () => {
  test("asks while a doc holds them, and stops once every doc synced", () => {
    expect(asks()).toBe(false)
    setUnsynced("a", true)
    setUnsynced("b", true)
    expect(unsyncedDocCount()).toBe(2)
    expect(asks()).toBe(true)
    setUnsynced("a", false)
    expect(asks()).toBe(true)
    setUnsynced("b", false)
    expect(asks()).toBe(false)
  })

  test("signing out discards them without asking again", () => {
    setUnsynced("a", true)
    discardUnsynced()
    expect(unsyncedDocCount()).toBe(0)
    expect(asks()).toBe(false)
  })
})
