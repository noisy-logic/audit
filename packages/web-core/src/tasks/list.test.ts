import { expect, test } from "bun:test"
import type { TaskListResult } from "@audit/domain/tasks/schema"
import { card, doing, todo } from "../../test/board-fixtures.ts"
import { groupMyTasks, mergePages, parseMyTasksSearch, withMyTasksSearch } from "./list.ts"

const names = {
  projectName: () => "Ops",
  category: {
    backlog: "Backlog",
    todo: "To do",
    in_progress: "Doing",
    done: "Done",
    canceled: "No",
  },
  priority: { none: "None", low: "Low", medium: "Medium", high: "High", urgent: "Urgent" },
} as const

test("a group continued on a later page keeps its first place", () => {
  const a = card("a", todo, "a")
  const b = card("b", doing, "b")
  const c = card("c", todo, "c")
  const page = (groups: TaskListResult["groups"]) =>
    ({ groups, nextCursor: null }) as TaskListResult
  const merged = mergePages([
    page([
      { key: "todo", label: "To do", tasks: [a] },
      { key: "doing", label: "Doing", tasks: [b] },
    ]),
    page([{ key: "todo", label: "To do", tasks: [c] }]),
  ])
  expect(merged.map((group) => [group.key, group.tasks.map((task) => task.id)])).toEqual([
    ["todo", [a.id, c.id]],
    ["doing", [b.id]],
  ])
})

test("by status, work in progress comes first; by priority, the most urgent", () => {
  const tasks = [
    card("a", todo, "a", { priority: "low" }),
    card("b", doing, "b", { priority: "urgent" }),
  ]
  expect(groupMyTasks(tasks, "status", names).map((group) => group.label)).toEqual([
    "Doing",
    "To do",
  ])
  expect(groupMyTasks(tasks, "priority", names).map((group) => group.label)).toEqual([
    "Urgent",
    "Low",
  ])
  expect(groupMyTasks(tasks, "none", names)).toHaveLength(1)
})

test("grouping by project, the default, stays out of the address and survives other changes", () => {
  expect(parseMyTasksSearch({ group: "project" })).toEqual({})
  const search = parseMyTasksSearch({ group: "status" })
  expect(withMyTasksSearch(search, { priority: "high" })).toEqual({
    priority: "high",
    group: "status",
  })
  expect(withMyTasksSearch(search, { group: undefined })).toEqual({})
})
