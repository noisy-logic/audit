import "../test/dom.ts"
import { describe, expect, test } from "bun:test"
import { QueryClient } from "@tanstack/query-core"
import type { Backlink, EntityRef } from "@audit/domain/docs/schema"
import type { EntityId, NotificationId, TaskId } from "@audit/domain/ids"
import type { Notification } from "@audit/domain/notifications/schema"
import type { ProjectSummary } from "@audit/domain/projects/schema"
import type { ActionContext } from "./actions/run.ts"
import type { NavEntry } from "./navigation.ts"

// Loaded after dom.ts registers the Lingui macro mock; static imports evaluate too early.
const { registerBuiltInFeatures } = await import("./built-in-features.ts")
const { registerWebFeature } = await import("./web-features.ts")
const { navigationEntries } = await import("./navigation.ts")
const { backlinkHref, entityHref } = await import("./entity-links.ts")
const { inboxHref } = await import("./inbox.ts")
const { entityActions } = await import("./actions/entity.ts")
const { parseLayout, rightViews } = await import("./docs/workspace-layout.ts")
const { invalidateTask } = await import("./tasks/queries.ts")

const id = "00000000-0000-4000-8000-0000000000e1" as EntityId
const ref = (fields: Partial<EntityRef>): EntityRef => ({
  id,
  restricted: false,
  deleted: false,
  ...fields,
})
const reminder = {
  id: "n1" as NotificationId,
  kind: "event_reminder",
  entityId: id,
  actorId: null,
  payload: { startsAt: "2026-06-11T09:00:00.000Z" },
  groupKey: "g",
  readAt: null,
  archivedAt: null,
  createdAt: new Date("2026-06-10T12:00:00Z"),
} as Notification
const backlink = { sourceId: id, sourceType: "event" } as Backlink
const project = { id: "p1", key: "OPS", name: "Ops", status: "active" } as ProjectSummary
const context: ActionContext = { queryClient: new QueryClient(), navigate: () => {} }
const projectViews = () =>
  entityActions(context, { kind: "project", project }, { me: undefined })[0]?.map(
    (action) => action.id,
  )
const idsOf = (group: NavEntry["group"]) =>
  navigationEntries
    .get()
    .filter((entry) => entry.group === group)
    .map((entry) => entry.id)

describe("the built-in features", () => {
  test("sit where they were and leave nothing behind once removed", () => {
    const release = registerBuiltInFeatures()
    expect(idsOf("workspace")).toEqual(["chat", "docs", "calendar", "projects"])
    expect(idsOf("knowledge")).toEqual(["tags", "graph"])
    expect(idsOf("project")).toEqual([
      "project-board",
      "project-list",
      "project-calendar",
      "project-docs",
      "project-graph",
      "project-settings",
    ])
    expect(idsOf("admin-infrastructure").slice(-2)).toEqual(["admin-maintenance", "admin-ai"])
    expect(idsOf("account").slice(2, 4)).toEqual(["settings-editor", "settings-assistant"])
    expect(entityHref(ref({ type: "event" }))).toBe(`/calendar?event=${id}`)
    expect(entityHref(ref({ type: "event", startsAt: "2026-06-10T15:00:00.000Z" }))).toBe(
      `/calendar?event=${id}&date=2026-06-10`,
    )
    expect(backlinkHref(backlink)).toBe(`/calendar?event=${id}`)
    expect(inboxHref(reminder)).toBe(`/calendar?event=${id}&date=2026-06-11`)
    expect(projectViews()).toEqual(["board", "list", "docs", "calendar", "settings"])
    expect(rightViews.get()).toEqual([
      "backlinks",
      "outgoing",
      "outline",
      "tags",
      "properties",
      "graph",
      "comments",
      "versions",
    ])
    expect(parseLayout(JSON.stringify({ rightView: "graph" })).rightView).toBe("graph")

    release()
    expect(navigationEntries.get().some((entry) => entry.id.includes("calendar"))).toBe(false)
    expect(entityHref(ref({ type: "event" }))).toBeUndefined()
    expect(backlinkHref(backlink)).toBeUndefined()
    expect(inboxHref(reminder)).toBeNull()
    expect(projectViews()).toEqual(["board", "list", "docs", "settings"])
    expect(rightViews.get()).not.toContain("graph")
    expect(parseLayout(JSON.stringify({ rightView: "graph" })).rightView).toBe("backlinks")
  })
})

describe("registerWebFeature", () => {
  test("a feature registered again replaces itself; its task views refresh with tasks", async () => {
    const refreshed: Array<unknown> = []
    const queryClient = new QueryClient()
    const watch = queryClient.getQueryCache().subscribe((event) => {
      if (event.type === "updated" && event.action.type === "invalidate")
        refreshed.push(event.query.queryKey[0])
    })
    queryClient.setQueryData(["timeline", "p1"], [])
    const feature = {
      id: "timeline",
      navigation: [
        {
          id: "timeline",
          group: "workspace" as const,
          label: () => "Timeline",
          icon: "list",
          path: "/x/timeline",
          places: ["sidebar" as const],
        },
      ],
      taskViews: [["timeline"]],
    }
    registerWebFeature(feature)
    const release = registerWebFeature(feature)
    expect(idsOf("workspace").filter((entry) => entry === "timeline")).toHaveLength(1)
    expect(idsOf("workspace").at(-1)).toBe("timeline")
    await invalidateTask(queryClient, "t1" as TaskId)
    expect(refreshed).toEqual(["timeline"])

    release()
    refreshed.length = 0
    await invalidateTask(queryClient, "t1" as TaskId)
    expect(refreshed).toEqual([])
    expect(idsOf("workspace")).not.toContain("timeline")
    watch()
  })
})
