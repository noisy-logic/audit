import { t as tMacro } from "@lingui/core/macro"
import { Plural, useLingui } from "@lingui/react/macro"
import { useInfiniteQuery, useQuery } from "@tanstack/react-query"
import { createFileRoute, Link } from "@tanstack/react-router"
import { ListChecks, ListFilter } from "lucide-react"
import { useMemo, useState } from "react"
import type { TaskId } from "@audit/domain/ids"
import type { ProjectSummary } from "@audit/domain/projects/schema"
import { roleAtLeast } from "@audit/domain/roles"
import type { ListTasksQuery, TaskGroup, TaskListResult } from "@audit/domain/tasks/schema"
import { Button } from "@audit/ui/button.tsx"
import { TableCard } from "@audit/ui/table.tsx"
import { BulkBar } from "../components/board/bulk-bar.tsx"
import { EmptyState, ErrorMessage } from "../components/feedback.tsx"
import { CLEARED_FILTERS, TaskFilterBar } from "../components/list/task-filter-bar.tsx"
import {
  countActiveFilters,
  parseCommentId,
  parseOpenTask,
  parseTaskSearch,
  withTaskSearch,
} from "../components/list/task-search.ts"
import { TaskTable, TaskTableSkeleton } from "../components/list/task-table.tsx"
import { WithProject } from "../components/list/with-project.tsx"
import { useAnnounceResults } from "../components/list/announce-results.ts"
import { taskNumber } from "../components/board/board-model.ts"
import { LazyTaskSheet } from "../components/task-panel/lazy-task-sheet.tsx"
import { boardsQuery, labelsQuery, membersQuery, taskListPagesQuery } from "../lib/queries.ts"

/**
 * The list query plus `task`, the number of the task open in the side panel, and `comment`, a
 * comment of it to bring into view.
 */
type ListSearch = ListTasksQuery & { readonly task?: number; readonly comment?: string }

export const Route = createFileRoute("/_app/p/$key/list")({
  staticData: { crumb: () => ({ label: tMacro`List` }) },
  validateSearch: (search: Record<string, unknown>): ListSearch => {
    const task = parseOpenTask(search["task"])
    const comment = parseCommentId(search["comment"])
    return {
      ...parseTaskSearch(search),
      ...(task === undefined ? {} : { task }),
      ...(task === undefined || comment === undefined ? {} : { comment }),
    }
  },
  component: ListPage,
})

/** Joins pages into one list: a group continued on a later page keeps its first place. */
function mergePages(pages: ReadonlyArray<TaskListResult>): TaskGroup[] {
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

function ListPage() {
  const { key } = Route.useParams()
  return (
    <WithProject projectKey={key}>{(project) => <ProjectList project={project} />}</WithProject>
  )
}

function ProjectList({ project }: { readonly project: ProjectSummary }) {
  const { t } = useLingui()
  const { task: openNumber, comment: openComment, ...search } = Route.useSearch()
  const navigate = Route.useNavigate()
  const tasks = useInfiniteQuery(taskListPagesQuery(project.id, search))
  const members = useQuery(membersQuery)
  const labels = useQuery(labelsQuery(project.id))
  const boards = useQuery(boardsQuery(project.id))
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())

  const groups = useMemo(() => mergePages(tasks.data?.pages ?? []), [tasks.data])
  const memberMap = useMemo(
    () => new Map((members.data ?? []).map((member) => [member.userId, member] as const)),
    [members.data],
  )
  const labelMap = useMemo(
    () => new Map((labels.data ?? []).map((label) => [label.id, label] as const)),
    [labels.data],
  )
  const columns = boards.data?.find((board) => board.id === project.defaultBoardId)?.columns ?? []
  const shown = groups.reduce((sum, group) => sum + group.tasks.length, 0)
  const visibleSelected = groups
    .flatMap((group) => group.tasks)
    .filter((task) => selected.has(task.id))
    .map((task) => task.id as TaskId)
  const filtered = countActiveFilters(search) > 0
  useAnnounceResults(JSON.stringify(search), tasks.isSuccess ? shown : undefined, tasks.hasNextPage)
  const canCreate =
    roleAtLeast(project.myRole ?? "viewer", "editor") && project.defaultBoardId !== null

  const update = (patch: Partial<Record<keyof ListTasksQuery, unknown>>) =>
    navigate({ search: (prev) => withTaskSearch(prev, patch) })

  const body = (() => {
    if (tasks.isPending) return <TaskTableSkeleton />
    if (tasks.isError) {
      return (
        <div className="p-4">
          <ErrorMessage error={tasks.error} onRetry={() => void tasks.refetch()} />
        </div>
      )
    }
    if (shown === 0) {
      return filtered ? (
        <EmptyState
          icon={ListFilter}
          title={t`No tasks match these filters.`}
          description={t`Change or clear the filters to see more tasks.`}
          action={
            <Button
              variant="outline"
              onClick={() =>
                navigate({
                  search: (prev) => withTaskSearch(prev, CLEARED_FILTERS),
                })
              }
            >
              {t`Clear filters`}
            </Button>
          }
        />
      ) : (
        <EmptyState
          icon={ListChecks}
          title={t`No tasks yet`}
          description={t`Tasks of this project are listed here, with their status, priority and due date.`}
          action={
            canCreate ? (
              <Button
                render={
                  <Link to="/p/$key/board" params={{ key: project.key }} search={{ new: "task" }} />
                }
              >
                {t`New task`}
              </Button>
            ) : undefined
          }
        />
      )
    }
    return (
      <TaskTable
        label={t`Tasks in ${project.name}`}
        groups={groups}
        showHeaders={search.groupBy !== undefined}
        members={memberMap}
        labels={labelMap}
        columns={columns}
        selected={selected}
        onSelectedChange={setSelected}
        onOpen={(task) =>
          void navigate({
            search: ({ comment: _comment, ...prev }) => ({
              ...prev,
              task: Number(taskNumber(task.key)),
            }),
          })
        }
      />
    )
  })()

  return (
    <>
      <TaskFilterBar projectId={project.id} query={search} onChange={update} sorting grouping />
      <TableCard
        footer={
          tasks.isSuccess && shown > 0 ? (
            <>
              <span className="tabular-nums">
                <Plural value={shown} one="# task shown" other="# tasks shown" />
              </span>
              {tasks.hasNextPage && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={tasks.isFetchingNextPage}
                  onClick={() => void tasks.fetchNextPage()}
                >
                  {tasks.isFetchingNextPage ? t`Loading…` : t`Load more tasks`}
                </Button>
              )}
            </>
          ) : undefined
        }
      >
        {body}
      </TableCard>
      {visibleSelected.length > 0 && (
        <BulkBar
          boardId={project.defaultBoardId}
          taskIds={visibleSelected}
          columns={columns}
          labels={labels.data ?? []}
          members={members.data ?? []}
          onDone={() => setSelected(new Set())}
        />
      )}
      <LazyTaskSheet
        project={project}
        number={openNumber}
        commentId={openComment}
        onClose={() =>
          void navigate({ search: ({ task: _task, comment: _comment, ...rest }) => rest })
        }
      />
    </>
  )
}
