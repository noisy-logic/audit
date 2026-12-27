import { describe, expect, test } from "bun:test"
import { isResourceAction, minimumRole } from "@audit/domain/permissions"

describe("resource actions", () => {
  test("a component type's action splits at its last dot", () => {
    expect(isResourceAction("mail:thread.read")).toBe(true)
    expect(minimumRole("mail:thread.read")).toBe("viewer")
    expect(minimumRole("mail:thread.manage_access")).toBe("manager")
    expect(isResourceAction("doc.read")).toBe(true)
  })

  test("names that are no type or no verb are refused", () => {
    for (const value of [
      "mail:thread",
      "mail:thread.",
      "mail:.read",
      ":thread.read",
      "Mail:thread.read",
      "mail:thread:x.read",
      "mail.thread.read",
      "doc.unknown",
      ".read",
    ]) {
      expect({ value, ok: isResourceAction(value) }).toEqual({ value, ok: false })
    }
  })
})
