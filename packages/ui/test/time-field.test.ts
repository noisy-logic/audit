import "../../../apps/web/test/dom.ts"
import { expect, test } from "bun:test"
// Loaded after dom.ts registers the Lingui macro mock.
const { parseTime } = await import("../src/time-field.tsx")

test("parseTime reads the ways people type a time", () => {
  expect(parseTime("10:50")).toBe("10:50")
  expect(parseTime("1050")).toBe("10:50")
  expect(parseTime("950")).toBe("09:50")
  expect(parseTime("10.50")).toBe("10:50")
  expect(parseTime("10h50")).toBe("10:50")
  expect(parseTime("14")).toBe("14:00")
  expect(parseTime("2:05 pm")).toBe("14:05")
  expect(parseTime("2:05 p. m.")).toBe("14:05")
  expect(parseTime("12am")).toBe("00:00")
  expect(parseTime("12:30 PM")).toBe("12:30")
})

test("parseTime refuses what is not a time", () => {
  expect(parseTime("25:00")).toBeNull()
  expect(parseTime("10:75")).toBeNull()
  expect(parseTime("13pm")).toBeNull()
  expect(parseTime("soon")).toBeNull()
})
