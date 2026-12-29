import { expect, test } from "bun:test"
import { checkTimezone } from "@audit/application/identity/accounts"
import { Effect, Exit } from "effect"

// Chromium reports India's zone as `Asia/Calcutta`, a name `Intl.supportedValuesOf` leaves out:
// joining or setting up from there was refused as an unknown zone.
test("a zone by its older name is taken; a made-up one is refused", () => {
  expect(Exit.isSuccess(Effect.runSyncExit(checkTimezone("Asia/Calcutta")))).toBe(true)
  expect(Exit.isSuccess(Effect.runSyncExit(checkTimezone("Asia/Kolkata")))).toBe(true)
  expect(Exit.isFailure(Effect.runSyncExit(checkTimezone("Mars/Olympus_Mons")))).toBe(true)
})
