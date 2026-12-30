import type { Member } from "@audit/domain/identity/schema"
import type { Label } from "@audit/domain/projects/schema"
import type { TagCount } from "@audit/domain/tags/schema"
import type { LabelId } from "@audit/domain/ids"
import type { TagPath } from "@audit/domain/tags/schema"
import type { ColumnCategory } from "@audit/domain/projects/schema"
import type { DuePreset, ListTasksQuery, Priority } from "@audit/domain/tasks/schema"
import type { ActiveFilters, FilterDefinition } from "@audit/kit/filter-bar"
import { tagTreeQuery } from "@audit/web-core/tags/queries"
import { categoryNames, priorityNames } from "@audit/web-core/tasks/labels"
import { PRIORITY_ORDER } from "@audit/web-core/tasks/search"
import { t } from "@lingui/core/macro"
import { useQuery, type UseQueryResult } from "@tanstack/solid-query"
import { createEffect, createSignal, on, onCleanup, type Accessor } from "solid-js"
import { duePresetOf } from "./board-search.ts"

/**
 * The search field of a filter bar: it shows what is typed at once, and the address follows once
 * typing pauses (`commit`, with `undefined` for an empty field).
 */
export const createSearchText = (
  current: Accessor<string | undefined>,
  commit: (text: string | undefined) => void,
) => {
  const [text, setText] = createSignal(current() ?? "")
  createEffect(on(current, (value) => setText(value ?? ""), { defer: true }))
  let typing: number | undefined
  const type = (value: string) => {
    setText(value)
    window.clearTimeout(typing)
    typing = window.setTimeout(() => commit(value.trim() === "" ? undefined : value.trim()), 250)
  }
  onCleanup(() => window.clearTimeout(typing))
  return { text, type }
}

/** The workspace's tags the tag filter offers, and what asks for them. */
export interface FilterTags {
  readonly tags: UseQueryResult<ReadonlyArray<TagCount>>
  /** The filter menu opened: its tag filter needs them. */
  readonly want: () => void
}

/**
 * The tags only the tag filter offers, asked for once the filter menu opens or a tag filter is on
 * (its pill needs them): a screen's first load neither waits on them nor loads the tags' API.
 */
export const useFilterTags = (tagOn: Accessor<boolean>): FilterTags => {
  const [wanted, setWanted] = createSignal(false)
  const tags = useQuery(() => ({ ...tagTreeQuery, enabled: wanted() || tagOn() }))
  return { tags, want: () => setWanted(true) }
}

/** The people an assignee filter offers: the person first as "Me", then the active members. */
export const assigneeOptions = (members: ReadonlyArray<Member>, me: string | undefined) => [
  ...(me === undefined ? [] : [{ value: me, label: t`Me` }]),
  ...members
    .filter((member) => member.userId !== me && member.deactivatedAt === null)
    .map((member) => ({ value: member.userId, label: member.displayName })),
]

/**
 * The task filters of the board, the list and My tasks: priority, due, tag (when tasks carry
 * any), label (when there are labels: one project's), and on a project's pages its status, open
 * or done, and mentions. The assignee filter is each screen's own.
 */
export const taskFilters = (options: {
  readonly tags: ReadonlyArray<TagCount>
  readonly labels: ReadonlyArray<Label>
  /** A project's board or list: My tasks is laid out by these already. */
  readonly project?: boolean
  /** The due filter on now: "Late or due this week" (Home's link) is named only while it is. */
  readonly due?: string
}): ReadonlyArray<FilterDefinition> => {
  // Tags carried by tasks, nested ones included (`area/sub` filters `area/sub/…` too).
  const tags = options.tags.filter((tag) => tag.tasks > 0).map((tag) => tag.path)
  return [
    {
      id: "priority",
      label: t`Priority`,
      single: true,
      options: PRIORITY_ORDER.map((value) => ({ value, label: priorityNames()[value] })),
    },
    {
      id: "due",
      label: t`Due`,
      single: true,
      options: [
        { value: "overdue", label: t`Overdue` },
        { value: "today", label: t`Today` },
        { value: "week", label: t`Next 7 days` },
        ...(options.due === "soon" ? [{ value: "soon", label: t`Late or due this week` }] : []),
        { value: "none", label: t`No due date` },
      ],
    },
    ...(options.labels.length === 0
      ? []
      : [
          {
            id: "label",
            label: t`Label`,
            single: true,
            options: options.labels.map((label) => ({ value: label.id, label: label.name })),
          },
        ]),
    ...(options.project !== true
      ? []
      : [
          {
            id: "category",
            label: t`Status`,
            single: true,
            options: Object.entries(categoryNames()).map(([value, label]) => ({ value, label })),
          },
          {
            id: "completed",
            label: t`Open or done`,
            single: true,
            options: [
              { value: "false", label: t`Open` },
              { value: "true", label: t`Done` },
            ],
          },
          {
            id: "mentions",
            label: t`Mentions`,
            single: true,
            options: [{ value: "me", label: t`Mentions or assigned to me` }],
          },
        ]),
    // Last: the tags come after the menu opened, and must not push an entry away from the pointer.
    ...(tags.length === 0
      ? []
      : [
          {
            id: "tag",
            label: t`Tag`,
            single: true,
            options: tags.map((path) => ({ value: path, label: `#${path}` })),
          },
        ]),
  ]
}

/** The pills a filter bar shows for these filters. */
export const activeTaskFilters = (query: Omit<ListTasksQuery, "assigneeId">): ActiveFilters => {
  const due = duePresetOf(query)
  return {
    priority: query.priority === undefined ? [] : [query.priority],
    due: due === undefined ? [] : [due],
    tag: query.tag === undefined ? [] : [query.tag],
    label: query.labelId === undefined ? [] : [query.labelId],
    category: query.category === undefined ? [] : [query.category],
    completed: query.completed === undefined ? [] : [String(query.completed)],
    mentions: query.mentionsMe === true ? ["me"] : [],
  }
}

/** The address's change for the pills a filter bar now shows. */
export const taskFiltersPatch = (next: ActiveFilters) => ({
  priority: next["priority"]?.[0] as Priority | undefined,
  tag: next["tag"]?.[0] as TagPath | undefined,
  labelId: next["label"]?.[0] as LabelId | undefined,
  category: next["category"]?.[0] as ColumnCategory | undefined,
  completed: next["completed"]?.[0] === undefined ? undefined : next["completed"][0] === "true",
  mentionsMe: next["mentions"]?.[0] === "me" ? true : undefined,
  // The preset itself, read on the day the page or a saved view opens; never fixed dates.
  due: next["due"]?.[0] as DuePreset | undefined,
  dueAfter: undefined,
  dueBefore: undefined,
})
