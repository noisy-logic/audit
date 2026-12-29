/** A part whose code is out of reach waits for the network; one that is gone fails. */
import "../../../packages/web-core/test/dom.ts"
import { afterEach, beforeEach, expect, test } from "bun:test"
import { reportServerReachable } from "@audit/web-core/connection"
import { loadPart } from "../src/lib/lazy.ts"

const fetchBefore = globalThis.fetch
let answers = true
beforeEach(() => {
  answers = true
  globalThis.fetch = (() =>
    answers
      ? Promise.resolve(new Response("{}"))
      : Promise.reject(new TypeError("offline"))) as never
})
afterEach(() => {
  globalThis.fetch = fetchBefore
  reportServerReachable(true)
})
const tick = () => new Promise((resolve) => setTimeout(resolve, 5))

test("a part whose code cannot be fetched offline loads once the server answers again", async () => {
  answers = false
  let asked = 0
  const part = loadPart(async () => {
    asked += 1
    if (!answers) throw new TypeError("Failed to fetch dynamically imported module")
    return "the part"
  })
  await tick()
  expect(asked).toBe(1)
  answers = true
  reportServerReachable(true)
  expect(await part).toBe("the part")
  expect(asked).toBe(2)
})

test("a part whose code is gone from a server that answers fails after a second try", async () => {
  let asked = 0
  const part = loadPart(async () => {
    asked += 1
    throw new TypeError("Failed to fetch dynamically imported module")
  })
  expect(await part.catch((error: Error) => error.message)).toContain("Failed to fetch")
  expect(asked).toBe(2)
})
