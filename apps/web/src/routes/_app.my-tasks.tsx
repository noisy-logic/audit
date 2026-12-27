import { Plural, useLingui } from "@lingui/react/macro"
import { t as tMacro } from "@lingui/core/macro"
import { useQuery } from "@tanstack/react-query"
import { createFileRoute, Link } from "@tanstack/react-router"
import { CircleCheckBig, ListFilter, Rows3 } from "lucide-react"
import { useMemo, useState } from "react"
import type { TaskId } from "@audit/domain/ids"
import type { ListTasksQuery } from "@audit/domain/tasks/schema"
import { Button } from "@audit/ui/button.tsx"
import { TableCard } from "@audit/ui/table.tsx"
import { BulkBar } from "../components/board/bulk-bar.tsx"
import { EmptyState, ErrorMessage, PageBody, PageHeader, Pending } from "../components/feedback.tsx"
import { CLEARED_FILTERS } from "@audit/web-core/tasks/search"
import { ChoiceMenu, TaskFilterBar } from "../components/list/task-filter-bar.tsx"
import { useTaskText } from "../components/list/task-labels.ts"
import { matchesTaskQuery } from "@audit/web-core/tasks/search"
import {
  groupMyTasks,
  type MyTasksGrouping,
  type MyTasksSearch,
  parseMyTasksSearch,
  withMyTasksSearch,
} from "@audit/web-core/tasks/list"
import { TaskTable, TaskTableSkeleton } from "../components/list/task-table.tsx"
import { useAnnounceResults } from "../components/list/announce-results.ts"
import { membersQuery, myTasksQuery, projectsQuery } from "@audit/web-core/queries"

export const Route = createFileRoute("/_app/my-tasks")({
  staticData: { crumb: () => ({ label: tMacro`My tasks` }) },
  validateSearch: parseMyTasksSearch,
  component: MyTasksPage,
})

function MyTasksPage() {
  const { t } = useLingui()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const mine = useQuery(myTasksQuery)
  const projects = useQuery(projectsQuery)
  const members = useQuery(membersQuery)
  const { priorities, categories } = useTaskText()
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const group: MyTasksGrouping = search.group ?? "project"

  const visible = useMemo(
    () => (mine.data ?? []).filter((task) => matchesTaskQuery(task, search)),
    [mine.data, search],
  )
  const groups = useMemo(
    () =>
      groupMyTasks(visible, group, {
        projectName: (task) =>
          projects.data?.find((project) => project.id === task.projectId)?.name ?? task.projectKey,
        category: categories,
        priority: priorities,
      }),
    [visible, group, projects.data, categories, priorities],
  )
  const memberMap = useMemo(
    () => new Map((members.data ?? []).map((member) => [member.userId, member] as const)),
    [members.data],
  )
  useAnnounceResults(JSON.stringify(search), mine.isSuccess ? visible.length : undefined)
  const visibleSelected = visible
    .filter((task) => selected.has(task.id))
    .map((task) => task.id as TaskId)

  const update = (
    patch: Partial<Record<keyof ListTasksQuery, unknown>> & {
      readonly group?: MyTasksSearch["group"] | undefined
    },
  ) => navigate({ search: (prev) => withMyTasksSearch(prev, patch), replace: true })

  const body = (() => {
    if (mine.isPending)
      return (
        <Pending>
          <TaskTableSkeleton />
        </Pending>
      )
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
