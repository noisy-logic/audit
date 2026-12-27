/** What the `mfaField` of their session may say: only `true` or a time within the session counts. */
import { expect, test } from "bun:test"
import { mfaAtOf } from "../src/provider.ts"

const now = Date.parse("2026-12-26T12:00:00Z")
const created = "2026-12-26T11:00:00.000Z"

test("true or a time within the session counts", () => {
  expect(mfaAtOf(true, created, now)?.toISOString()).toBe(created)
  expect(mfaAtOf("2026-12-26T11:30:00.000Z", created, now)?.toISOString()).toBe(
    "2026-12-26T11:30:00.000Z",
  )
  expect(mfaAtOf(Date.parse("2026-12-26T11:00:30Z"), created, now)).not.toBeNull()
})

test("0, false, null, nonsense or a time outside the session counts as no second factor", () => {
  for (const value of [0, 1, false, null, "", "yes", "1970-01-01T00:00:00Z", now + 3_600_000]) {
    expect({ value, at: mfaAtOf(value, created, now) }).toEqual({ value, at: null })
  }
  expect(mfaAtOf("2026-12-26T11:30:00.000Z", "not a time", now)).toBeNull()
})
