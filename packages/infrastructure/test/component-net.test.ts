/**
 * `host.net.resolvePublic` tells a lookup that failed (worth retrying) from an address the server
 * must not reach (not worth retrying), so a resolver outage does not look like a private host.
 */
import { resolvePublicWith } from "@audit/infrastructure/components/runtime"
import { expect, test } from "bun:test"

const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => "resolved",
    (error: { code?: string }) => error.code,
  )

test("a failed or empty lookup is unresolved", async () => {
  const outage = resolvePublicWith(() => Promise.reject(new Error("SERVFAIL")))
  expect(await codeOf(outage("mail.example.com"))).toBe("unresolved")
  const empty = resolvePublicWith(() => Promise.resolve([]))
  expect(await codeOf(empty("mail.example.com"))).toBe("unresolved")
})

test("a private address or a local name is not public", async () => {
  const mixed = resolvePublicWith(() => Promise.resolve(["93.184.216.34", "10.0.0.5"]))
  expect(await codeOf(mixed("mail.example.com"))).toBe("not_public")
  const none = resolvePublicWith(() => Promise.reject(new Error("not asked")))
  expect(await codeOf(none("localhost"))).toBe("not_public")
  expect(await codeOf(none("127.0.0.1"))).toBe("not_public")
})

test("public addresses are returned", async () => {
  const lookup = resolvePublicWith(() => Promise.resolve(["93.184.216.34"]))
  expect(await lookup("mail.example.com")).toEqual(["93.184.216.34"])
})
