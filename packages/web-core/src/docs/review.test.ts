import { describe, expect, test } from "bun:test"
import { reviewDue, reviewState } from "./properties.ts"

const DAY = 86_400_000
const created = new Date("2026-12-30T10:00:00Z")

describe("reviewState", () => {
  test("a doc never verified is due an interval after it was created, not at once", () => {
    const doc = { reviewEveryDays: 7, verifiedAt: null, createdAt: created }
    expect(reviewState(doc, created.getTime() + DAY)).toBe("current")
    expect(reviewDue(doc)).toEqual(new Date(created.getTime() + 7 * DAY))
    expect(reviewState(doc, created.getTime() + 7 * DAY)).toBe("due")
  })

  test("a verified doc counts from its last verification", () => {
    const verifiedAt = new Date(created.getTime() + 30 * DAY)
    const doc = { reviewEveryDays: 7, verifiedAt, createdAt: created }
    expect(reviewState(doc, verifiedAt.getTime() + 6 * DAY)).toBe("current")
    expect(reviewState(doc, verifiedAt.getTime() + 7 * DAY)).toBe("due")
  })

  test("without an interval review is off", () => {
    const doc = { reviewEveryDays: null, verifiedAt: null, createdAt: created }
    expect(reviewState(doc, created.getTime() + 999 * DAY)).toBe("off")
    expect(reviewDue(doc)).toBeNull()
  })
})
