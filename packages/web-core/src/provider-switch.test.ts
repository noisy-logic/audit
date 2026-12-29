import { describe, expect, test } from "bun:test"
import { ApiError } from "./api.ts"
import {
  minutesLeft,
  missingSteps,
  parseTestReturn,
  TEST_MS,
  testRefusal,
  testRemaining,
} from "./provider-switch.ts"

const at = new Date("2027-01-01T10:00:00Z")
const now = at.getTime()
const report = { digest: "d1", blocker: null }

describe("missingSteps", () => {
  test("unsaved changes come before anything else", () => {
    expect(
      missingSteps({ unsaved: true, digest: "d1", tested: undefined, report: undefined, now }),
    ).toEqual(["save"])
  })

  test("saved settings the provider refuses must be completed", () => {
    expect(
      missingSteps({ unsaved: false, digest: null, tested: undefined, report: undefined, now }),
    ).toEqual(["complete"])
  })

  test("a test of other settings does not count, nor a report run on them", () => {
    expect(
      missingSteps({
        unsaved: false,
        digest: "d2",
        tested: { digest: "d1", at },
        report,
        now,
      }),
    ).toEqual(["test", "report"])
  })

  test("a test older than 15 minutes has expired", () => {
    expect(
      missingSteps({
        unsaved: false,
        digest: "d1",
        tested: { digest: "d1", at },
        report,
        now: now + TEST_MS,
      }),
    ).toEqual(["expired"])
  })

  test("a policy the provider cannot meet blocks the switch", () => {
    expect(
      missingSteps({
        unsaved: false,
        digest: "d1",
        tested: { digest: "d1", at },
        report: { digest: "d1", blocker: "second factor" },
        now,
      }),
    ).toEqual(["blocked"])
  })

  test("nothing is missing after a fresh test and a clean report", () => {
    expect(
      missingSteps({ unsaved: false, digest: "d1", tested: { digest: "d1", at }, report, now }),
    ).toEqual([])
  })
})

test("the time left rounds up to whole minutes and stops at zero", () => {
  const tested = { digest: "d1", at }
  expect(minutesLeft(testRemaining(tested, "d1", now + 1_000))).toBe(15)
  expect(minutesLeft(testRemaining(tested, "d1", now + TEST_MS - 1_000))).toBe(1)
  expect(testRemaining(tested, "d1", now + TEST_MS + 1)).toBe(0)
  expect(testRemaining(tested, "other", now)).toBe(0)
})

test("a refused test says whether the credentials, a second step or the account was wrong", () => {
  const refused = (field: string, message: string) =>
    new ApiError("ValidationError", { _tag: "ValidationError", field, message })
  expect(testRefusal(refused("password", "The provider refused these credentials"), false)).toBe(
    "credentials",
  )
  expect(
    testRefusal(
      refused("password", "Test with an account the provider signs in without a second step"),
      false,
    ),
  ).toBe("second_step")
  expect(testRefusal(refused("password", "At least 10 characters"), true)).toBe("password_rule")
  expect(
    testRefusal(refused("provider", "That sign-in belongs to someone else, not to you"), false),
  ).toBe("other_account")
  expect(testRefusal(new ApiError("RateLimited", { retryAfterSeconds: 5 }), false)).toBe("limited")
  expect(testRefusal(new Error("offline"), false)).toBe("unknown")
})

test("a test's answer is read from the fragment the server sends back", () => {
  expect(parseTestReturn("#test=ok")).toEqual({ _tag: "Tested" })
  expect(parseTestReturn("#error=other_account")).toEqual({
    _tag: "Refused",
    reason: "other_account",
  })
  expect(parseTestReturn("")).toBeNull()
  expect(parseTestReturn("#section")).toBeNull()
})
