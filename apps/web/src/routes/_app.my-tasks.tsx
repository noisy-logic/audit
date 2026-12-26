import { Plural, useLingui } from "@lingui/react/macro"
import { t as tMacro } from "@lingui/core/macro"
import { useQuery } from "@tanstack/react-query"
import { createFileRoute, Link } from "@tanstack/react-router"
import { CircleCheckBig, ListFilter, Rows3 } from "lucide-react"
import { useMemo, useState } from "react"
import type { TaskId } from "@audit/domain/ids"
import type { ListTasksQuery, TaskCard, TaskGroup } from "@audit/domain/tasks/schema"
import { Button } from "@audit/ui/button.tsx"
import { TableCard } from "@audit/ui/table.tsx"
import { BulkBar } from "../components/board/bulk-bar.tsx"
import { EmptyState, ErrorMessage, PageBody, PageHeader } from "../components/feedback.tsx"
import { ChoiceMenu, CLEARED_FILTERS, TaskFilterBar } from "../components/list/task-filter-bar.tsx"
import { useTaskText } from "../components/list/task-labels.ts"
import { parseTaskSearch, withTaskSearch } from "../components/list/task-search.ts"
import { TaskTable, TaskTableSkeleton } from "../components/list/task-table.tsx"
import { membersQuery, myTasksQuery, projectsQuery } from "../lib/queries.ts"

const GROUPS = ["project", "status", "priority", "none"] as const
type Grouping = (typeof GROUPS)[number]

/** The task filters plus how to group; every task here is open and assigned to the caller. */
type MyTasksSearch = ListTasksQuery & { readonly group?: Exclude<Grouping, "project"> }

export const Route = createFileRoute("/_app/my-tasks")({
  staticData: { crumb: () => ({ label: tMacro`My tasks` }) },
  validateSearch: (search: Record<string, unknown>): MyTasksSearch => {
    const group = GROUPS.find((value) => value !== "project" && value === search["group"])
    return {
      ...parseTaskSearch(search),
      ...(group === undefined || group === "project" ? {} : { group }),
    }
  },
  component: MyTasksPage,
})

const PRIORITY_RANK = { urgent: 0, high: 1, medium: 2, low: 3, none: 4 } as const
const CATEGORY_RANK = { in_progress: 0, todo: 1, backlog: 2, done: 3, canceled: 4 } as const

/** Start of a `YYYY-MM-DD` day in local time, as the date filters mean it. */
const dayStart = (day: string) => {
  const [year = 0, month = 1, date = 1] = day.split("-").map(Number)
  return new Date(year, month - 1, date).getTime()
}

/**
 * The list's filters, applied here: the endpoint returns every open task of the caller at once,
 * so filtering in the browser shows the same tasks the server would.
 */
function matches(task: TaskCard, query: ListTasksQuery): boolean {
  const text = query.text?.toLowerCase()
  if (
    text !== undefined &&
    !task.title.toLowerCase().includes(text) &&
    !task.key.toLowerCase().includes(text)
  ) {
    return false
  }
  if (query.priority !== undefined && task.priority !== query.priority) return false
  if (query.category !== undefined && task.columnCategory !== query.category) return false
  const tag = query.tag
  if (tag !== undefined && !task.tags.some((path) => path === tag || path.startsWith(`${tag}/`))) {
    return false
  }
  const due = task.dueAt?.getTime()
  if (query.dueAfter !== undefined && (due === undefined || due < dayStart(query.dueAfter))) {
    return false
  }
  if (query.dueBefore !== undefined && (due === undefined || due >= dayStart(query.dueBefore))) {
    return false
  }
  return true
}

function MyTasksPage() {
  const { t } = useLingui()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const mine = useQuery(myTasksQuery)
  const projects = useQuery(projectsQuery)
  const members = useQuery(membersQuery)
  const { priorities, categories } = useTaskText()
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const group: Grouping = search.group ?? "project"

  const visible = useMemo(
    () => (mine.data ?? []).filter((task) => matches(task, search)),
    [mine.data, search],
  )
  const groups = useMemo((): TaskGroup[] => {
    if (group === "none") return [{ key: "all", label: "", tasks: visible }]
    const buckets = new Map<string, { label: string; rank: number; tasks: TaskCard[] }>()
    for (const task of visible) {
      const [key, label, rank] =
        group === "project"
          ? [
              task.projectKey,
              projects.data?.find((project) => project.id === task.projectId)?.name ??
                task.projectKey,
              0,
            ]
          : group === "status"
            ? [
                task.columnCategory,
                categories[task.columnCategory],
                CATEGORY_RANK[task.columnCategory],
              ]
            : [task.priority, priorities[task.priority], PRIORITY_RANK[task.priority]]
      const bucket = buckets.get(key)
      if (bucket === undefined) buckets.set(key, { label, rank, tasks: [task] })
      else bucket.tasks.push(task)
    }
    return [...buckets]
      .sort(([, a], [, b]) => a.rank - b.rank)
      .map(([key, bucket]) => ({ key, label: bucket.label, tasks: bucket.tasks }))
  }, [visible, group, projects.data, categories, priorities])
  const memberMap = useMemo(
    () => new Map((members.data ?? []).map((member) => [member.userId, member] as const)),
    [members.data],
  )
  const visibleSelected = visible
    .filter((task) => selected.has(task.id))
    .map((task) => task.id as TaskId)

  const update = (
    patch: Partial<Record<keyof ListTasksQuery, unknown>> & {
      readonly group?: MyTasksSearch["group"] | undefined
    },
  ) =>
    navigate({
      search: (prev) => {
        const next = "group" in patch ? patch.group : prev.group
        return { ...withTaskSearch(prev, patch), ...(next === undefined ? {} : { group: next }) }
      },
      replace: true,
    })

  const body = (() => {
    if (mine.isPending) return <TaskTableSkeleton />
    if (mine.isError) {
      return (
        <div className="p-4">
          <ErrorMessage error={mine.error} onRetry={() => void mine.refetch()} />
        </div>
      )
    }
    if (mine.data.length === 0) {
      return (
        <EmptyState
          icon={CircleCheckBig}
          title={t`Nothing assigned to you`}
          description={t`Open tasks assigned to you, from every project you can see, show up here.`}
          action={<Button render={<Link to="/projects" />}>{t`Browse projects`}</Button>}
        />
      )
    }
    if (visible.length === 0) {
      return (
        <EmptyState
          icon={ListFilter}
          title={t`No tasks match these filters.`}
          description={t`Change or clear the filters to see more tasks.`}
          action={
            <Button variant="outline" onClick={() => update(CLEARED_FILTERS)}>
              {t`Clear filters`}
            </Button>
          }
        />
      )
    }
    return (
      <TaskTable
        label={t`My tasks`}
        groups={groups}
        showHeaders={group !== "none"}
        members={memberMap}
        selected={selected}
        onSelectedChange={setSelected}
      />
    )
  })()

  return (
    <PageBody width="list">
      <PageHeader
        title={t`My tasks`}
        description={t`Open tasks assigned to you across every project.`}
      />
      <TaskFilterBar
        projectId={null}
        query={search}
        onChange={update}
        sorting={false}
        grouping={false}
        mentions={false}
        completion={false}
        actions={
          <ChoiceMenu
            icon={Rows3}
            label={t`Group by`}
            value={group}
            options={[
              { value: "project", label: t`Project` },
              { value: "status", label: t`Status` },
              { value: "priority", label: t`Priority` },
              { value: "none", label: t`No grouping` },
            ]}
            onChange={(value) => update({ group: value === "project" ? undefined : value })}
          />
        }
      />
      <TableCard
        footer={
          mine.isSuccess && visible.length > 0 ? (
            <span className="tabular-nums">
              <Plural value={visible.length} one="# task shown" other="# tasks shown" />
            </span>
          ) : undefined
        }
      >
        {body}
      </TableCard>
      {visibleSelected.length > 0 && (
        <BulkBar
          boardId={null}
          taskIds={visibleSelected}
          columns={[]}
          labels={[]}
          members={members.data ?? []}
          onDone={() => setSelected(new Set())}
        />
      )}
    </PageBody>
  )
}
