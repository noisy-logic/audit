import { t as tMacro } from "@lingui/core/macro"
import { useLingui } from "@lingui/react/macro"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { createFileRoute, Link } from "@tanstack/react-router"
import { useCallback, useMemo, useState } from "react"
import { KanbanSquare, Plus } from "lucide-react"
import { roleAtLeast } from "@audit/domain/roles"
import { Button } from "@audit/ui/button.tsx"
import { Skeleton } from "@audit/ui/skeleton.tsx"
import type { ListTasksQuery } from "@audit/domain/tasks/schema"
import type { BoardId, TaskId } from "@audit/domain/ids"
import type { ProjectSummary } from "@audit/domain/projects/schema"
import type {
  BoardView as BoardViewModel,
  TaskCard as TaskCardModel,
} from "@audit/domain/tasks/schema"
import { Avatar, AvatarFallback } from "@audit/ui/avatar.tsx"
import { BoardView } from "../components/board/board-view.tsx"
import { BulkBar } from "../components/board/bulk-bar.tsx"
import {
  cardDomId,
  lanesOf,
  taskNumber,
  validateBoardSearch,
  type MoveRequest,
} from "../components/board/board-model.ts"
import {
  useCreateTask,
  useLoadMoreColumn,
  useMoveTask,
} from "../components/board/board-mutations.ts"
import { useBoardShortcuts, useReducedMotion } from "../components/board/hooks.ts"
import { SavedFilters } from "../components/board/saved-filters.tsx"
import { NewTaskDialog } from "../components/board/new-task-dialog.tsx"
import { TaskQuickEdit, type QuickEditMode } from "../components/board/task-quick-edit.tsx"
import { TaskSheet } from "../components/task-panel/task-sheet.tsx"
import { EmptyState, ErrorMessage } from "../components/feedback.tsx"
import { TaskFilterBar } from "../components/list/task-filter-bar.tsx"
import { initials } from "../components/shell/path.ts"
import {
  countActiveFilters,
  withTaskSearch,
  parseCommentId,
  parseOpenTask,
} from "../components/list/task-search.ts"
import { useMe } from "../components/use-me.ts"
import { useAnnounceResults } from "../components/list/announce-results.ts"
import { boardViewQuery, labelsQuery, membersQuery, projectsQuery } from "../lib/queries.ts"
import { usePresence, useRealtimeScopes } from "../lib/realtime.ts"
import { TriageButton, TriageResultPanel, useTriage } from "../components/board/board-ai-menu.tsx"
import { useAiPageContext } from "../components/ai/ai-store.ts"

/**
 * Filters, `new=task` (a one-shot request to open the new-task entry), `task`, the number of
 * the task open in the side panel, and `comment`, a comment of it to bring into view.
 */
type BoardRouteSearch = ListTasksQuery & {
  readonly new?: "task"
  readonly task?: number
  readonly comment?: string
}

/** The filters alone: no new-task request and no open task. */
const filtersOf = ({
  new: _request,
  task: _task,
  comment: _comment,
  ...rest
}: BoardRouteSearch): ListTasksQuery => rest

/** Drops the one-shot `new` request so a refresh does not reopen the entry. */
const withoutNewRequest = ({ new: _request, ...rest }: BoardRouteSearch): BoardRouteSearch => rest

export const Route = createFileRoute("/_app/p/$key/board")({
  staticData: { crumb: () => ({ label: tMacro`Board` }) },
  validateSearch: (search: Record<string, unknown>): BoardRouteSearch => {
    const task = parseOpenTask(search["task"])
    const comment = parseCommentId(search["comment"])
    return {
      ...validateBoardSearch(search),
      ...(search["new"] === "task" ? { new: "task" as const } : {}),
      ...(task === undefined ? {} : { task }),
      ...(task === undefined || comment === undefined ? {} : { comment }),
    }
  },
  component: BoardPage,
})

function BoardPage() {
  const { t } = useLingui()
  const { key } = Route.useParams()
  const projects = useQuery(projectsQuery)

  if (projects.isPending) return <BoardSkeleton />
  if (projects.isError) {
    return <ErrorMessage error={projects.error} onRetry={() => void projects.refetch()} />
  }

  const project = projects.data.find((candidate) => candidate.key === key)
  if (project === undefined) return <p role="alert">{t`Project not found.`}</p>
  if (project.defaultBoardId === null) {
    return (
      <EmptyState
        icon={KanbanSquare}
        title={t`This project has no board.`}
        description={t`Boards are created in the project's settings.`}
        action={
          roleAtLeast(project.myRole ?? "viewer", "manager") ? (
            <Button render={<Link to="/p/$key/settings" params={{ key }} />}>
              {t`Open settings`}
            </Button>
          ) : undefined
        }
      />
    )
  }

  return <BoardScreen project={project} boardId={project.defaultBoardId} />
}

/** Placeholder columns the size of the real ones, so the board does not jump when it loads. */
function BoardSkeleton() {
  const { t } = useLingui()
  return (
    <div
      aria-busy="true"
      aria-label={t`Loading the board`}
      className="flex min-h-0 flex-1 flex-col"
    >
      <div className="mb-4 flex gap-2">
        <Skeleton className="h-(--control-md) w-64 max-w-full" />
        <Skeleton className="h-(--control-md) w-24" />
      </div>
      <BoardSkeletonColumns />
    </div>
  )
}

interface BoardScreenProps {
  readonly project: ProjectSummary
  readonly boardId: BoardId
}

const toggleIn = (list: ReadonlyArray<TaskId>, id: TaskId) =>
  list.includes(id) ? list.filter((item) => item !== id) : [...list, id]

function BoardScreen({ project, boardId }: BoardScreenProps) {
  const { t } = useLingui()
  const navigate = Route.useNavigate()
  const search = Route.useSearch()
  const newRequest = search.new
  const query = useMemo(() => filtersOf(search), [search])
  useAiPageContext(boardId)
  const triage = useTriage(boardId)
  const me = useMe()
  const reduced = useReducedMotion()
  const scope = `project:${project.key}`
  const canEdit = roleAtLeast(project.myRole ?? "viewer", "editor")

  useRealtimeScopes([scope])
  const viewers = usePresence(scope).filter((viewer) => viewer.userId !== me.userId)

  const view = useQuery(boardViewQuery(boardId, query))
  useAnnounceResults(
    JSON.stringify(query),
    view.data?.columns.reduce((sum, column) => sum + column.taskCount, 0),
  )
  const labels = useQuery(labelsQuery(project.id))
  const members = useQuery(membersQuery)

  const queryClient = useQueryClient()
  const { mutate: moveTask } = useMoveTask(boardId)
  const { mutate: createTask } = useCreateTask(boardId)
  const loadMore = useLoadMoreColumn(boardId, query)
  const { mutate: loadMoreColumn } = loadMore

  const [selected, setSelected] = useState<ReadonlyArray<TaskId>>([])
  const [focusedId, setFocusedId] = useState<string | null>(null)
  const [quick, setQuick] = useState<{ mode: QuickEditMode; card: TaskCardModel } | null>(null)

  const labelMap = useMemo(
    () => new Map((labels.data ?? []).map((label) => [label.id, label] as const)),
    [labels.data],
  )
  const memberMap = useMemo(
    () => new Map((members.data ?? []).map((member) => [member.userId, member] as const)),
    [members.data],
  )
  const visibleSelected = useMemo(() => {
    if (view.data === undefined) return selected
    const visible = new Set(
      view.data.columns.flatMap((column) => column.tasks.map((task) => task.id)),
    )
    return selected.filter((id) => visible.has(id))
  }, [selected, view.data])
  const selectedSet = useMemo(() => new Set<string>(visibleSelected), [visibleSelected])

  const patchSearch = useCallback(
    (patch: Partial<Record<keyof ListTasksQuery, unknown>>) =>
      void navigate({
        search: (prev) => withTaskSearch(filtersOf(prev), patch),
        replace: true,
      }),
    [navigate],
  )

  const openTask = useCallback(
    (card: TaskCardModel) =>
      void navigate({
        search: ({ comment: _comment, ...prev }) => ({
          ...prev,
          task: Number(taskNumber(card.key)),
        }),
      }),
    [navigate],
  )

  // Stable handlers: columns and cards are memoised on them, which keeps drags smooth.
  const onToggle = useCallback(
    (taskId: string) => setSelected((current) => toggleIn(current, taskId as TaskId)),
    [setSelected],
  )
  const onMove = useCallback((request: MoveRequest) => moveTask(request), [moveTask])
  const onLoadMore = useCallback(
    (columnId: string) => {
      const column = queryClient
        .getQueryData<BoardViewModel>(boardViewQuery(boardId, query).queryKey)
        ?.columns.find((candidate) => candidate.id === columnId)
      if (column?.nextCursor) loadMoreColumn({ columnId: column.id, cursor: column.nextCursor })
    },
    [queryClient, boardId, query, loadMoreColumn],
  )

  const shortcuts = (() => {
    const board = view.data
    const focused = (): TaskCardModel | undefined =>
      board?.columns.flatMap((column) => column.tasks).find((task) => task.id === focusedId)
    // A long column renders the card only once it has scrolled it into view.
    const focusTask = (id: string, attempt = 0) => {
      const title = document
        .getElementById(cardDomId(id))
        ?.querySelector<HTMLElement>("[data-card-title]")
      if (title) title.focus()
      else if (attempt < 10) requestAnimationFrame(() => focusTask(id, attempt + 1))
    }
    const order = board === undefined ? [] : Object.values(lanesOf(board)).flat()
    const step = (delta: number) => {
      if (order.length === 0) return
      const index = focusedId === null ? -1 : order.indexOf(focusedId)
      const next = order[(index + delta + order.length) % order.length]
      if (next !== undefined) {
        setFocusedId(next)
        focusTask(next)
      }
    }
    const withCard = (mode: QuickEditMode) => () => {
      const card = focused()
      if (card !== undefined) setQuick({ mode, card })
    }
    return {
      c: () => {
        const columnId = focused()?.columnId ?? board?.columns[0]?.id
        if (columnId !== undefined) document.getElementById(`quick-add-${columnId}`)?.focus()
      },
      e: () => {
        const card = focused()
        if (card !== undefined) openTask(card)
      },
      a: withCard("assign"),
      l: withCard("label"),
      m: withCard("move"),
      x: () => {
        const id = focused()?.id
        if (id !== undefined) onToggle(id)
      },
      j: () => step(1),
      k: () => step(-1),
    }
  })()

  useBoardShortcuts(shortcuts)

  const toolbar = (
    <TaskFilterBar
      projectId={project.id}
      query={query}
      onChange={patchSearch}
      sorting={false}
      grouping={false}
      actions={
        <>
          {viewers.length > 0 && (
            <ul aria-label={t`Also viewing`} className="flex -space-x-1.5 max-sm:hidden">
              {viewers.map((viewer) => (
                <li key={viewer.userId} title={viewer.name}>
                  <Avatar className="size-6 ring-2 ring-canvas">
                    <AvatarFallback className="text-[10px]">{initials(viewer.name)}</AvatarFallback>
                  </Avatar>
                  <span className="sr-only">{t`${viewer.name} is viewing`}</span>
                </li>
              ))}
            </ul>
          )}
          <SavedFilters
            projectId={project.id}
            query={query}
            onApply={(filter) => navigate({ search: filter, replace: true })}
          />
          <TriageButton triage={triage} />
          {canEdit && (
            <Button
              onClick={() =>
                navigate({ search: (prev) => ({ ...prev, new: "task" as const }), replace: true })
              }
            >
              <Plus aria-hidden="true" />
              <span className="max-sm:sr-only">{t`New task`}</span>
            </Button>
          )}
        </>
      }
    />
  )

  if (view.isPending) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {toolbar}
        <BoardSkeletonColumns />
      </div>
    )
  }
  if (view.isError) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {toolbar}
        <ErrorMessage error={view.error} onRetry={() => void view.refetch()} />
      </div>
    )
  }

  const board = view.data
  const quickCard = quick?.card
  const nothingMatches =
    countActiveFilters(query) > 0 && board.columns.every((column) => column.taskCount === 0)

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {toolbar}
      <TriageResultPanel triage={triage} />
      {nothingMatches && (
        <output className="mb-3 flex flex-wrap items-center gap-2 text-base text-fg-muted">
          {t`No tasks match these filters.`}
          <Button variant="link" onClick={() => navigate({ search: {}, replace: true })}>
            {t`Clear filters`}
          </Button>
        </output>
      )}
      {visibleSelected.length > 0 ? (
        <BulkBar
          boardId={boardId}
          taskIds={visibleSelected}
          columns={board.columns}
          labels={labels.data ?? []}
          members={members.data ?? []}
          onDone={() => setSelected([])}
        />
      ) : null}
      <BoardView
        view={board}
        labels={labelMap}
        members={memberMap}
        selected={selectedSet}
        reduced={reduced}
        canAdd={canEdit}
        focusedId={focusedId}
        onToggle={onToggle}
        onOpen={openTask}
        onFocus={setFocusedId}
        onMove={onMove}
        onQuickAdd={createTask}
        onLoadMore={onLoadMore}
        loadingColumnId={loadMore.isPending ? (loadMore.variables?.columnId ?? null) : null}
      />
      {quick !== null && quickCard !== undefined ? (
        <TaskQuickEdit
          key={`${quickCard.id}-${quick.mode}`}
          boardId={boardId}
          mode={quick.mode}
          card={quickCard}
          view={board}
          labels={labels.data ?? []}
          members={members.data ?? []}
          onClose={() => setQuick(null)}
        />
      ) : null}
      <NewTaskDialog
        open={newRequest === "task"}
        columns={board.columns}
        onOpenChange={(open) => {
          if (!open) void navigate({ search: withoutNewRequest, replace: true })
        }}
        onCreate={createTask}
      />
      <TaskSheet
        project={project}
        number={search.task}
        commentId={search.comment}
        onClose={() =>
          void navigate({ search: ({ task: _task, comment: _comment, ...rest }) => rest })
        }
      />
    </div>
  )
}

function BoardSkeletonColumns() {
  return (
    <div aria-busy="true" className="flex min-h-0 flex-1 gap-2 overflow-hidden">
      {[5, 3, 4, 2].map((cards, column) => (
        <div
          key={column}
          className="flex min-w-[17.5rem] flex-[0_1_17.5rem] md:min-w-60 flex-col gap-1.5 rounded-lg border border-hairline bg-recessed p-1.5"
        >
          <Skeleton className="m-1.5 h-4 w-24" />
          {Array.from({ length: cards }, (_, card) => (
            <Skeleton key={card} className="h-20 w-full rounded-lg" />
          ))}
        </div>
      ))}
    </div>
  )
}
