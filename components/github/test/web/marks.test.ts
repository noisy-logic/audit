/** The mark a task's card shows of what it tracks: every state its own icon, not only its tint. */
import { expect, test } from "bun:test"
import { loadTable, translator } from "../../src/web/i18n.ts"
import { markOf } from "../../src/web/marks.ts"

const t = translator(await loadTable("en"))

test("each state of an issue or pull request has its own icon and words", () => {
  const states = [
    { kind: "issue", state: "open" },
    { kind: "issue", state: "closed" },
    { kind: "pull", state: "open" },
    { kind: "pull", state: "merged" },
    { kind: "pull", state: "closed" },
  ] as const
  const marks = states.map((item) => markOf(t, { paused: null, items: [item] })!)
  expect(marks.map((mark) => mark.label)).toEqual([
    "Issue open",
    "Issue closed",
    "Pull request open",
    "Pull request merged",
    "Pull request closed without merging",
  ])
  expect(new Set(marks.map((mark) => mark.icon)).size).toBe(states.length)
})

test("several items say how many are open; paused says so first; nothing seen, no mark", () => {
  expect(
    markOf(t, {
      paused: null,
      items: [
        { kind: "issue", state: "closed" },
        { kind: "pull", state: "open" },
      ],
    }),
  ).toEqual({ icon: "git-pull-request", label: "2 GitHub items, 1 open" })
  expect(
    markOf(t, {
      paused: null,
      items: [
        { kind: "issue", state: "closed" },
        { kind: "pull", state: "merged" },
      ],
    }),
  ).toEqual({ icon: "circle-check", label: "2 GitHub items, all finished", tone: "success" })
  expect(markOf(t, { paused: "github_access", items: [{ kind: "issue", state: "open" }] })).toEqual(
    { icon: "pause", label: "GitHub tracking paused", tone: "warning" },
  )
  expect(markOf(t, { paused: null, items: [] })).toBeUndefined()
})
