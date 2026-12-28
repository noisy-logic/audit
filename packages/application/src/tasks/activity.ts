/**
 * A task's activity in words: what each entry changed, from what to what, with names in place of
 * ids. Only what the reader may see: a column of the task's own board, the members' names, the
 * project's labels, and the title of a parent task the reader can read (else it is left out).
 */
import type { BoardId, ColumnId, LabelId, TaskId, UserId } from "@audit/domain/ids"
import type { ActivityChange } from "@audit/domain/tasks/schema"
import { Effect } from "effect"
import { taskRows } from "./cards.ts"
import { TaskReads } from "./ports.ts"

/** A trail entry as stored: its diff of fields, and its details (a move's columns). */
export interface StoredActivity {
  readonly action: string
  readonly diff: unknown
  readonly details: unknown
}

type Pair = readonly [unknown, unknown]

const record = (value: unknown): Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

const pairOf = (diff: Readonly<Record<string, unknown>>, field: string): Pair | undefined => {
  const value = diff[field]
  return Array.isArray(value) && value.length === 2 ? (value as unknown as Pair) : undefined
}

const strings = (value: unknown): ReadonlyArray<string> =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []

const text = (value: unknown): string | null =>
  typeof value === "string" ? value : typeof value === "number" ? String(value) : null

/** What a list field gained and lost, by the names `name` gives (ids without one are left out). */
const listChange = (
  field: "assignees" | "labels" | "tags",
  pair: Pair,
  name: (id: string) => string | undefined,
): ActivityChange | undefined => {
  const before = strings(pair[0])
  const after = strings(pair[1])
  const added = after.filter((id) => !before.includes(id)).flatMap((id) => name(id) ?? [])
  const removed = before.filter((id) => !after.includes(id)).flatMap((id) => name(id) ?? [])
  if (added.length === 0 && removed.length === 0) return undefined
  return { field, added, removed }
}

/** The changes of each entry, in order; an entry that says it all on its own has none. */
export const describeActivity = (
  entries: ReadonlyArray<StoredActivity>,
  task: { readonly boardId: BoardId },
) =>
  Effect.gen(function* () {
    const reads = yield* TaskReads
    const diffs = entries.map((entry) => record(entry.diff))
    const details = entries.map((entry) => record(entry.details))
    const ids = (field: string) =>
      [
        ...new Set(
          diffs.flatMap((diff) => {
            const pair = pairOf(diff, field)
            return pair === undefined ? [] : [...strings(pair[0]), ...strings(pair[1])]
          }),
        ),
      ] as Array<string>
    const userIds = ids("assignees") as Array<UserId>
    const labelIds = ids("labels") as Array<LabelId>
    const parentIds = [
      ...new Set(
        diffs.flatMap((diff) => {
          const pair = pairOf(diff, "parentId")
          return pair === undefined ? [] : [text(pair[0]), text(pair[1])].flatMap((id) => id ?? [])
        }),
      ),
    ] as Array<TaskId>
    const moved = entries.some((entry) => entry.action === "task.moved")
    const [columns, people, labels, parents] = yield* Effect.all([
      moved ? reads.listBoardColumns(task.boardId) : Effect.succeed([]),
      userIds.length > 0 ? reads.listDisplayNames(userIds) : Effect.succeed([]),
      labelIds.length > 0 ? reads.listLabelNames(labelIds) : Effect.succeed([]),
      // Only the tasks the reader can read come back.
      parentIds.length > 0 ? taskRows({ ids: parentIds }) : Effect.succeed([]),
    ])
    const columnName = new Map<string, string>(columns.map((column) => [column.id, column.name]))
    const personName = new Map<string, string>(people.map((row) => [row.id, row.name]))
    const labelName = new Map<string, string>(labels.map((row) => [row.id, row.name]))
    const parentTitle = new Map<string, string>(parents.map((row) => [row.id, row.title]))

    return entries.map((entry, at): ReadonlyArray<ActivityChange> => {
      const diff = diffs[at]!
      const detail = details[at]!
      const changes: Array<ActivityChange> = []
      if (entry.action === "task.moved") {
        const from = text(detail["from"])
        const to = text(detail["to"])
        changes.push({
          field: "status",
          from: from === null ? null : (columnName.get(from as ColumnId) ?? null),
          to: to === null ? null : (columnName.get(to as ColumnId) ?? null),
        })
      }
      for (const field of ["title", "priority", "startAt", "dueAt", "estimate"] as const) {
        const pair = pairOf(diff, field)
        if (pair !== undefined) changes.push({ field, from: text(pair[0]), to: text(pair[1]) })
      }
      const parent = pairOf(diff, "parentId")
      if (parent !== undefined) {
        const side = (value: unknown) => {
          const id = text(value)
          if (id === null) return { value: null, hidden: false }
          const title = parentTitle.get(id)
          return title === undefined
            ? { value: null, hidden: true }
            : { value: title, hidden: false }
        }
        const from = side(parent[0])
        const to = side(parent[1])
        changes.push({
          field: "parent",
          from: from.value,
          to: to.value,
          ...(from.hidden || to.hidden ? { hidden: true } : {}),
        })
      }
      const lists = [
        ["assignees", (id: string) => personName.get(id)],
        ["labels", (id: string) => labelName.get(id)],
        ["tags", (id: string) => id],
      ] as const
      for (const [field, name] of lists) {
        const pair = pairOf(diff, field)
        const change = pair === undefined ? undefined : listChange(field, pair, name)
        if (change !== undefined) changes.push(change)
      }
      if (detail["descriptionChanged"] === true) changes.push({ field: "description" })
      return changes
    })
  })
