import "../../../packages/web-core/test/dom.ts"
import { expect, test } from "bun:test"
import type { TrailEvent } from "@audit/domain/trail/schema"

// Loaded after dom.ts registers the Lingui macro mock, which a static import would come before.
const { actionOptions, entityWords } = await import("../src/admin/trail-words.ts")

const event = (action: string, details: Record<string, unknown>) =>
  ({
    action,
    entityId: null,
    entityType: null,
    meta: { details },
    diff: null,
  }) as unknown as TrailEvent

const names = {
  person: () => undefined,
  project: () => undefined,
  component: (id: string) => (id === "calendar" ? "Calendar" : undefined),
}

test("an entry about no stored thing names the component, invite or address in its details", () => {
  expect(entityWords(event("component.activated", { componentId: "calendar" }), names)).toBe(
    "Component: Calendar",
  )
  // Uninstalled: by its id.
  expect(entityWords(event("component.updated", { componentId: "gone" }), names)).toBe(
    "Component: gone",
  )
  expect(entityWords(event("invite.created", { email: "ana@example.test" }), names)).toBe(
    "Invite: ana@example.test",
  )
  expect(entityWords(event("auth.sign_in_failed", { email: "typo@example.test" }), names)).toBe(
    "typo@example.test",
  )
  expect(entityWords(event("tasks.remind_overdue", {}), names)).toBeUndefined()
})

test("Action offers the known actions by their words, and an id typed as it is first", () => {
  const signedIn = actionOptions("", []).find((option) => option.value === "auth.signed_in")
  expect(signedIn?.label).toBe("Signed in")
  expect(actionOptions("calendar.event.create", [])[0]?.value).toBe("calendar.event.create")
  // A known id typed is offered once.
  const typed = actionOptions("auth.signed_in", [])
  expect(typed.filter((option) => option.value === "auth.signed_in")).toHaveLength(1)
  expect(typed[0]?.value).toBe("auth.signed_in")
})
