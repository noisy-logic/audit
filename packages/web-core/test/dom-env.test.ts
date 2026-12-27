import "./dom.ts"
import { expect, test } from "bun:test"
import { Hash } from "effect"

// A failed API call carries its `Response`, and Effect hashes the failure through every key and
// getter. happy-dom's `Response` holds the page's window; walking it never ended once a few
// component files had filled the page, and starved the next file.
test("hashing a response of the page reads nothing of the page", () => {
  let reads = 0
  Object.defineProperty(document, "probe", { configurable: true, get: () => ++reads })
  try {
    Hash.hash(Response.json({ _tag: "Unavailable" }, { status: 503 }))
  } finally {
    Reflect.deleteProperty(document, "probe")
  }
  expect(reads).toBe(0)
})
