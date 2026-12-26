import { describe, expect, test } from "bun:test"
import { formatBytes } from "./format.ts"

describe("formatBytes", () => {
  test("whole bytes use the B symbol, not the spelled-out unit", () => {
    expect(formatBytes("en", 0)).toBe("0 B")
    expect(formatBytes("en", 512)).toBe("512 B")
  })

  test("larger sizes use the locale's unit", () => {
    expect(formatBytes("en", 1536)).toBe("1.5 kB")
  })
})
