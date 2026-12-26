import { describe, expect, test } from "bun:test"
import { missingRequirement } from "../src/components/requirements.ts"

const rooms = { id: "rooms", provides: { "rooms.availability": "1.2.0" } }
const report = { id: "rooms-report", requires: { "rooms.availability": "^1.0.0" } }

describe("missingRequirement", () => {
  test("a provider running at a version in range meets it", () => {
    expect(missingRequirement(report, [rooms])).toBeNull()
  })

  test("says whether the provider is missing, stopped or at another version", () => {
    expect(missingRequirement(report, [])).toBe(
      "It requires rooms.availability ^1.0.0, which no running component provides",
    )
    expect(missingRequirement(report, [], [rooms])).toBe(
      "It requires rooms.availability ^1.0.0, which rooms provides but is not running",
    )
    expect(
      missingRequirement({ ...report, requires: { "rooms.availability": "^2.0.0" } }, [rooms]),
    ).toBe("It requires rooms.availability ^2.0.0; rooms provides 1.2.0")
  })

  test("names a circular requirement", () => {
    const a = { id: "a", requires: { "b.y": "^1.0.0" }, provides: { "a.x": "1.0.0" } }
    const b = { id: "b", requires: { "a.x": "^1.0.0" }, provides: { "b.y": "1.0.0" } }
    expect(missingRequirement(a, [], [b])).toBe(
      "It requires b.y ^1.0.0 from b, which requires a service of a in turn: neither can start until one of them drops that requirement",
    )
  })

  test("a component never provides for itself", () => {
    const own = { id: "rooms", provides: rooms.provides, requires: report.requires }
    expect(missingRequirement(own, [own])).not.toBeNull()
  })
})
