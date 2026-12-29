import "../test/dom.ts"
import { expect, test } from "bun:test"
import { discardHeld, takePreloaded } from "./preload.ts"

test("an answer nobody took is let go, so its connection to the server closes", async () => {
  let letGo = 0
  const answer = () =>
    Promise.resolve(
      new Response(
        new ReadableStream({
          cancel: () => {
            letGo += 1
          },
        }),
      ),
    )
  globalThis.auditPreloaded = { "/api/me": answer(), "/api/components": answer() }
  const taken = await takePreloaded(new URL("/api/me", location.origin), undefined)
  discardHeld()
  await new Promise((resolve) => setTimeout(resolve))
  // The one the app took is the app's to read.
  expect(letGo).toBe(1)
  expect(taken?.bodyUsed).toBe(false)
})
