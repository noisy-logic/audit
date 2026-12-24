import { describe, expect, test } from "bun:test"
import { sidebarDefault } from "./sidebar-context.ts"

const base = { sidebarWidth: 260, docs: false, docsPanes: 44 }

describe("sidebarDefault", () => {
  test("starts as the rail from 768 to 1100 px, in its own context", () => {
    expect(sidebarDefault({ ...base, viewport: 1024 })).toEqual({
      context: "narrow",
      defaultOpen: false,
    })
    expect(sidebarDefault({ ...base, viewport: 1100 })).toEqual({
      context: undefined,
      defaultOpen: true,
    })
  })

  test("collapses on docs at 1440 when the note would get under 700 px", () => {
    // (1440 - 260) × 56 % = 661 px of note beside an open sidebar.
    expect(sidebarDefault({ ...base, viewport: 1440, docs: true })).toEqual({
      context: "docs",
      defaultOpen: false,
    })
    // With the side panel closed the note has room.
    expect(sidebarDefault({ ...base, viewport: 1440, docs: true, docsPanes: 20 })).toEqual({
      context: undefined,
      defaultOpen: true,
    })
  })

  test("other pages at 1440 keep the sidebar open", () => {
    expect(sidebarDefault({ ...base, viewport: 1440 }).defaultOpen).toBe(true)
  })
})
