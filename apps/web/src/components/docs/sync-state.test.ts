import { describe, expect, test } from "bun:test"
import { syncState } from "./sync-state.ts"

describe("syncState", () => {
  test("offline never claims the changes are saved, even with the handshake still set", () => {
    expect(syncState({ unsaved: false, online: false, synced: true, pending: false })).toBe(
      "offline",
    )
    expect(syncState({ unsaved: false, online: false, synced: true, pending: true })).toBe(
      "offline",
    )
  })

  test("edits the server has not confirmed are saving, not saved", () => {
    expect(syncState({ unsaved: false, online: true, synced: true, pending: true })).toBe("saving")
    expect(syncState({ unsaved: false, online: true, synced: true, pending: false })).toBe("synced")
  })

  test("back online, it reconnects before saying saved", () => {
    expect(syncState({ unsaved: false, online: true, synced: false, pending: true })).toBe(
      "connecting",
    )
  })

  test("refused edits win over everything", () => {
    expect(syncState({ unsaved: true, online: false, synced: true, pending: false })).toBe(
      "unsaved",
    )
  })
})
