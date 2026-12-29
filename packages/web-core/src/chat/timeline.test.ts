import { beforeAll, describe, expect, test } from "bun:test"
import type { Message } from "@audit/domain/chat/schema"
import { i18n } from "../i18n.ts"
import { buildRows, newFromOthers, type Row } from "./timeline.ts"

beforeAll(() => i18n.loadAndActivate({ locale: "en", messages: {} }))

const labels = { today: "Today", yesterday: "Yesterday" }

const message = (id: string, author: string, at: string, deleted = false): Message =>
  ({
    id,
    author: { id: author, name: author },
    createdAt: new Date(at),
    deletedAt: deleted ? new Date(at) : null,
  }) as unknown as Message

const shape = (rows: ReadonlyArray<Row>) =>
  rows.map((row) =>
    row.kind === "message" ? `${row.message.id}${row.compact ? "+" : ""}` : row.kind,
  )

describe("buildRows", () => {
  test("groups one author's messages a few minutes apart, and starts a new group otherwise", () => {
    const rows = buildRows(
      [
        message("a", "ana", "2026-03-02T10:00:00Z"),
        message("b", "ana", "2026-03-02T10:04:00Z"),
        message("c", "ana", "2026-03-02T10:10:00Z"),
        message("d", "bruno", "2026-03-02T10:11:00Z"),
        message("e", "bruno", "2026-03-02T10:12:00Z", true),
        message("f", "bruno", "2026-03-02T10:13:00Z"),
      ],
      null,
      "me",
      labels,
      false,
    )
    // Never read: everything is new, so the divider opens the timeline.
    expect(shape(rows)).toEqual(["divider", "day", "a", "b+", "c", "d", "e", "f"])
  })

  test("the unread divider and a new day both break a group", () => {
    const rows = buildRows(
      [
        message("a", "ana", "2026-03-02T23:58:00Z"),
        message("b", "ana", "2026-03-02T23:59:00Z"),
        message("c", "ana", "2026-03-03T00:01:00Z"),
      ],
      "a",
      "me",
      labels,
      true,
    )
    // Local days differ by time zone; only the breaks around the divider are fixed.
    expect(shape(rows).slice(0, 4)).toEqual(["intro", "day", "a", "divider"])
    expect(shape(rows)).toContain("b")
    expect(shape(rows)).not.toContain("b+")
  })

  test("no divider when the newest message is already read", () => {
    const rows = buildRows([message("a", "ana", "2026-03-02T10:00:00Z")], "a", "me", labels, false)
    expect(shape(rows)).toEqual(["day", "a"])
  })

  test("what you send yourself after your last read is not under a New divider", () => {
    const messages = [
      message("a", "ana", "2026-03-02T10:00:00Z"),
      message("b", "me", "2026-03-02T10:01:00Z"),
      message("c", "ana", "2026-03-02T10:02:00Z"),
    ]
    expect(shape(buildRows(messages.slice(0, 2), "a", "me", labels, false))).toEqual([
      "day",
      "a",
      "b",
    ])
    // A reply from someone else after yours is new.
    expect(shape(buildRows(messages, "a", "me", labels, false))).toEqual([
      "day",
      "a",
      "b",
      "divider",
      "c",
    ])
  })
})

describe("newFromOthers", () => {
  test("counts only someone else's messages among the rows come at the end", () => {
    const rows = [
      ...buildRows(
        [
          message("a", "bruno", "2026-03-02T10:00:00Z"),
          message("b", "ana", "2026-03-03T10:00:00Z"),
          message("c", "bruno", "2026-03-03T10:01:00Z"),
          message("d", "ana", "2026-03-03T10:02:00Z"),
        ],
        null,
        "ana",
        labels,
        false,
      ),
      { kind: "outgoing" as const },
    ]
    // Old: the divider, a's day and a; new: b's day, b, c, d and the message being sent.
    expect(newFromOthers(rows, (index) => index < 3, "ana")).toBe(1)
    expect(newFromOthers(rows, () => true, "ana")).toBe(0)
  })
})
