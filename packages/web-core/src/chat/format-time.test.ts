import { expect, test } from "bun:test"
import { formatMessageTime } from "./format-time.ts"

test("chat times are in the profile's time zone and written like the rest of the app", () => {
  const at = "2026-12-28T15:05:00Z"
  // 15:05 UTC is past midnight in Tokyo, and the hour is not zero-padded.
  expect(formatMessageTime(at, "en", "short", "Asia/Tokyo")).toBe("12:05 AM")
  expect(formatMessageTime(at, "en", "short", "America/Sao_Paulo")).toBe("12:05 PM")
  expect(formatMessageTime(at, "en", "full", "Asia/Tokyo")).toBe(
    "Tuesday, December 29, 2026 at 12:05 AM",
  )
})
