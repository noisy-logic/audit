/**
 * The task list and My tasks: pages joined into groups, My tasks' own grouping and its search.
 * The server sorts and pages the project list; My tasks gets every open task assigned to the
 * caller at once and groups them here.
 */
import type { ColumnCategory } from "@audit/domain/projects/schema"
import type {
  ListTasksQuery,
  Priority,
  TaskCard,
  TaskGroup,
  TaskListResult,
} from "@audit/domain/tasks/schema"
import { parseTaskSearch, withTaskSearch, type TaskSearchPatch } from "./search.ts"

/** Joins pages into one list: a group continued on a later page keeps its first place. */
export const mergePages = (pages: ReadonlyArray<TaskListResult>): TaskGroup[] => {
  const groups = new Map<string, TaskGroup>()
  for (const page of pages) {
    for (const group of page.groups) {
      const merged = groups.get(group.key)
      groups.set(
        group.key,
        merged === undefined ? group : { ...merged, tasks: [...merged.tasks, ...group.tasks] },
      )
    }
  }
  return [...groups.values()]
}

export const MY_TASKS_GROUPS = ["project", "status", "priority", "none"] as const
export type MyTasksGrouping = (typeof MY_TASKS_GROUPS)[number]

/** The task filters plus how to group; every task in My tasks is open and the caller's. */
export type MyTasksSearch = ListTasksQuery & {
  readonly group?: Exclude<MyTasksGrouping, "project">
}

/** Reads My tasks' search params; grouping by project, the default, stays out of the address. */
export const parseMyTasksSearch = (search: Record<string, unknown>): MyTasksSearch => {
  const group = MY_TASKS_GROUPS.find((value) => value !== "project" && value === search["group"])
  return {
    ...parseTaskSearch(search),
    ...(group === undefined || group === "project" ? {} : { group }),
  }
}

/** Merges a patch into My tasks' search; `group` stays unless the patch names it. */
export const withMyTasksSearch = (
  current: MyTasksSearch,
  patch: TaskSearchPatch & { readonly group?: MyTasksSearch["group"] | undefined },
): MyTasksSearch => {
  const group = "group" in patch ? patch.group : current.group
  return { ...withTaskSearch(current, patch), ...(group === undefined ? {} : { group }) }
}

const PRIORITY_RANK = { urgent: 0, high: 1, medium: 2, low: 3, none: 4 } as const
const CATEGORY_RANK = { in_progress: 0, todo: 1, backlog: 2, done: 3, canceled: 4 } as const

/**
 * My tasks in groups: by project (named by `projectName`, in the order first met), by status
 * (work in progress first) or by priority (most urgent first), or all in one.
 */
export const groupMyTasks = (
  tasks: ReadonlyArray<TaskCard>,
  group: MyTasksGrouping,
  names: {
    readonly projectName: (task: TaskCard) => string
    readonly category: Readonly<Record<ColumnCategory, string>>
    readonly priority: Readonly<Record<Priority, string>>
  },
): TaskGroup[] => {
  if (group === "none") return [{ key: "all", label: "", tasks: [...tasks] }]
  const buckets = new Map<string, { label: string; rank: number; tasks: TaskCard[] }>()
  for (const task of tasks) {
    const [key, label, rank] =
      group === "project"
        ? [task.projectSlug, names.projectName(task), 0]
        : group === "status"
          ? [
              task.columnCategory,
              names.category[task.columnCategory],
              CATEGORY_RANK[task.columnCategory],
            ]
          : [task.priority, names.priority[task.priority], PRIORITY_RANK[task.priority]]
    const bucket = buckets.get(key)
    if (bucket === undefined) buckets.set(key, { label, rank, tasks: [task] })
    else bucket.tasks.push(task)
  }
  return [...buckets]
    .sort(([, a], [, b]) => a.rank - b.rank)
    .map(([key, bucket]) => ({ key, label: bucket.label, tasks: bucket.tasks }))
}
