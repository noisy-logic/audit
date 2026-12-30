import "../../../packages/web-core/test/dom.ts"
import { beforeAll, expect, test } from "bun:test"
import type { ActivityEntry } from "@audit/domain/tasks/schema"
import { i18n } from "@audit/web-core/i18n"

// Loaded after dom.ts registers the Lingui macro mock, which a static import would come before.
const { entryText } = await import("../src/tasks/task-activity.tsx")

beforeAll(() => i18n.loadAndActivate({ locale: "en", messages: {} }))

const entry = (changes: ActivityEntry["changes"]): ActivityEntry =>
  ({
    id: "1",
    action: "task.updated",
    actorId: null,
    createdAt: new Date("2027-01-01T10:00:00Z"),
    diff: null,
    changes,
  }) as ActivityEntry

test("a change to the same value is not told, and an entry with nothing left is left out", () => {
  // A card moved inside its column, a date saved again at another hour of the same day.
  expect(entryText(entry([{ field: "status", from: "Backlog", to: "Backlog" }]))).toBeUndefined()
  expect(
    entryText(
      entry([{ field: "dueAt", from: "2027-02-01T00:00:00.000Z", to: "2027-02-01T09:00:00.000Z" }]),
    ),
  ).toBeUndefined()
  // The rest of an entry stays.
  expect(
    entryText(
      entry([
        { field: "status", from: "Backlog", to: "Backlog" },
        { field: "status", from: "Backlog", to: "Done" },
      ]),
    ),
  ).toBe("moved it from Backlog to Done")
  // An entry without changes still says what it was.
  expect(entryText({ ...entry(undefined), action: "task.created" })).toBe("created the task")
})
