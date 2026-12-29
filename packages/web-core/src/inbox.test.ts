import { describe, expect, test } from "bun:test"
import type { EntityId, NotificationId } from "@audit/domain/ids"
import type { Notification } from "@audit/domain/notifications/schema"
import { groupByDay, groupByItem, inboxHref, inView, subjectParts } from "./inbox.ts"

const note = (fields: Partial<Notification>): Notification => ({
  id: "n1" as NotificationId,
  kind: "mention",
  entityId: "m1" as EntityId,
  actorId: null,
  payload: {},
  groupKey: "g",
  readAt: null,
  archivedAt: null,
  createdAt: new Date("2026-06-10T12:00:00Z"),
  ...fields,
})

describe("inboxHref", () => {
  test.each<[string, Partial<Notification>, string | null]>([
    ["task mention", { payload: { ref: "ops#42" } }, "/p/ops/t/42"],
    [
      "comment mention opens the comment",
      { payload: { ref: "ops#42", commentId: "c9" } },
      "/p/ops/t/42?comment=c9",
    ],
    [
      "new comment opens the comment",
      { kind: "comment_added", payload: { ref: "ops#42", commentId: "c9" } },
      "/p/ops/t/42?comment=c9",
    ],
    [
      "a task whose project the reader may not see opens by its id",
      { kind: "task_assigned", payload: { projectId: "p1", number: 42, title: "Plan" } },
      "/t/m1",
    ],
    ["chat mention opens the message", { payload: { channelId: "c1" } }, "/c/c1/t/m1"],
    [
      "thread reply opens the thread",
      { kind: "thread_reply", payload: { channelId: "c1", rootId: "r1", messageId: "m2" } },
      "/c/c1/t/r1",
    ],
    [
      "direct message opens the message",
      { kind: "direct_message", payload: { channelId: "d1", messageId: "m3" } },
      "/c/d1/t/m3",
    ],
    ["doc review", { kind: "doc_review_due", payload: { docId: "doc1" } }, "/docs/doc1"],
    [
      "doc comment mention opens the comment",
      {
        entityId: "doc1" as EntityId,
        payload: { docId: "doc1", title: "Quarterly plan", commentId: "c9" },
      },
      "/docs/doc1?comment=c9",
    ],
    [
      "an older doc comment mention, without the doc in its payload, still opens the comment",
      { entityId: "doc1" as EntityId, payload: { commentId: "c9" } },
      "/docs/doc1?comment=c9",
    ],
    ["new member", { kind: "invite_accepted", entityId: "u1" as EntityId }, "/dm/u1"],
  ])("%s", (_name, fields, expected) => {
    expect(inboxHref(note(fields))).toBe(expected)
  })
})

describe("subjectParts", () => {
  test("a doc comment mention reads as its doc", () => {
    const notification = note({
      entityId: "doc1" as EntityId,
      payload: { docId: "doc1", title: "Quarterly plan", commentId: "c9" },
    })
    expect(subjectParts(notification)).toEqual({ ref: null, title: "Quarterly plan" })
  })

  test("a task reads as its current ref and title, and by its number without a ref", () => {
    const payload = { projectId: "p1", number: 42, title: "Fix login" }
    expect(subjectParts(note({ payload: { ...payload, ref: "engineering#42" } }))).toEqual({
      ref: "engineering#42",
      title: "Fix login",
    })
    expect(subjectParts(note({ payload }))).toEqual({ ref: "#42", title: "Fix login" })
  })
})

describe("inView", () => {
  test("mentions and assignments pick their kinds; unread and read split by readAt", () => {
    const read = note({ kind: "task_assigned", readAt: new Date() })
    expect(inView(read, "assignments")).toBe(true)
    expect(inView(read, "mentions")).toBe(false)
    expect(inView(read, "unread")).toBe(false)
    expect(inView(read, "read")).toBe(true)
  })
})

describe("groupByDay", () => {
  test("splits items by the day of their latest entry in the reader's zone", () => {
    const groups = groupByItem([
      note({
        id: "a" as NotificationId,
        entityId: "x" as EntityId,
        createdAt: new Date("2026-06-10T02:00:00Z"),
      }),
      note({
        id: "b" as NotificationId,
        entityId: "y" as EntityId,
        createdAt: new Date("2026-06-10T01:00:00Z"),
      }),
    ])
    const days = groupByDay(groups, "America/Sao_Paulo")
    expect(days.map((day) => [day.date, day.groups.length])).toEqual([["2026-06-09", 2]])
    expect(groupByDay(groups, "UTC").map((day) => day.date)).toEqual(["2026-06-10"])
  })
})
