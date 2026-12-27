import { describe, expect, test } from "bun:test"
import type { ProjectSummary } from "@audit/domain/projects/schema"
import type { TaskCard } from "@audit/domain/tasks/schema"
import { dueTasks, homeProjects } from "./home.ts"

const task = (id: string, due: string | null, done = false) =>
  ({
    id,
    dueAt: due === null ? null : new Date(`${due}T00:00:00Z`),
    completedAt: done ? new Date() : null,
  }) as TaskCard

const project = (id: string, changed: string, fields: Partial<ProjectSummary> = {}) =>
  ({
    id,
    status: "active",
    metadataOnly: false,
    activity: { openTaskCount: 1, overdueTaskCount: 0, lastActivityAt: new Date(changed) },
    ...fields,
  }) as ProjectSummary

describe("dueTasks", () => {
  test("splits by UTC day, late in the evening west of UTC too", () => {
    // 23:30 on the 10th in New York is already the 11th in UTC, the day due dates are kept on.
    const now = new Date("2027-03-11T03:30:00Z")
    const split = dueTasks(
      [
        task("late", "2027-03-10"),
        task("today", "2027-03-11"),
        task("soon", "2027-03-17"),
        task("later", "2027-03-18"),
        task("undated", null),
        task("done", "2027-03-01", true),
      ],
      now,
    )
    expect(split.overdue.map((item) => String(item.id))).toEqual(["late"])
    expect(split.today.map((item) => String(item.id))).toEqual(["today"])
    expect(split.soon.map((item) => String(item.id))).toEqual(["soon"])
    expect(split.later).toBe(2)
  })
})

describe("homeProjects", () => {
  test("starred first in their order, then by last change; archived and unnamed ones out", () => {
    const ordered = homeProjects(
      [
        project("old", "2027-01-01"),
        project("new", "2027-03-01"),
        project("pinned-b", "2026-01-01"),
        project("pinned-a", "2026-01-01"),
        project("archived", "2027-04-01", { status: "archived" }),
        project("hidden", "2027-04-01", { metadataOnly: true }),
      ],
      ["pinned-a", "pinned-b"],
    )
    expect(ordered.map((item) => String(item.id))).toEqual(["pinned-a", "pinned-b", "new", "old"])
  })
})
