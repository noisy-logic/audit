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
  kind: "timeline_due",
  entityId: id,
  actorId: null,
  payload: { startsAt: "2026-06-11T09:00:00.000Z" },
  groupKey: "g",
  readAt: null,
  archivedAt: null,
  createdAt: new Date("2026-06-10T12:00:00Z"),
} as Notification
const backlink = { sourceId: id, sourceType: "timeline:entry" } as unknown as Backlink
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
    expect(idsOf("workspace")).toEqual(["chat", "docs", "projects"])
    expect(idsOf("knowledge")).toEqual(["tags", "graph"])
    expect(idsOf("project")).toEqual([
      "project-board",
      "project-list",
      "project-docs",
      "project-graph",
      "project-settings",
    ])
    expect(idsOf("admin-infrastructure").slice(-2)).toEqual(["admin-maintenance", "admin-ai"])
    expect(idsOf("account").slice(2, 4)).toEqual(["settings-editor", "settings-assistant"])
    expect(projectViews()).toEqual(["board", "list", "docs", "settings"])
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
    expect(navigationEntries.get().some((entry) => entry.id.includes("graph"))).toBe(false)
    expect(rightViews.get()).not.toContain("graph")
    expect(parseLayout(JSON.stringify({ rightView: "graph" })).rightView).toBe("backlinks")
  })
})

describe("registerWebFeature", () => {
  test("a feature registered again replaces itself; its items, kinds and task views go with it", async () => {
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
      items: {
        "timeline:entry": {
          href: (item: { readonly id: string; readonly startsAt?: string | undefined }) =>
            `/x/timeline/?entry=${item.id}&day=${item.startsAt?.slice(0, 10) ?? ""}`,
        },
      },
      notifications: {
        timeline_due: (_: unknown, text: (key: string) => string | null) =>
          `/x/timeline/?day=${text("startsAt")?.slice(0, 10) ?? ""}`,
      },
      taskViews: [["timeline"]],
    }
    registerWebFeature(feature)
    const release = registerWebFeature(feature)
    expect(idsOf("workspace").filter((entry) => entry === "timeline")).toHaveLength(1)
    expect(idsOf("workspace").at(-1)).toBe("timeline")
    await invalidateTask(queryClient, "t1" as TaskId)
    expect(refreshed).toEqual(["timeline"])
    const entry = ref({ type: "timeline:entry", startsAt: "2026-06-10T15:00:00.000Z" })
    expect(entityHref(entry)).toBe(`/x/timeline/?entry=${id}&day=2026-06-10`)
    expect(backlinkHref(backlink)).toBe(`/x/timeline/?entry=${id}&day=`)
    expect(inboxHref(reminder)).toBe("/x/timeline/?day=2026-06-11")

    release()
    refreshed.length = 0
    await invalidateTask(queryClient, "t1" as TaskId)
    expect(refreshed).toEqual([])
    expect(idsOf("workspace")).not.toContain("timeline")
    expect(entityHref(entry)).toBeUndefined()
    expect(backlinkHref(backlink)).toBeUndefined()
    expect(inboxHref(reminder)).toBeNull()
    watch()
  })
})
