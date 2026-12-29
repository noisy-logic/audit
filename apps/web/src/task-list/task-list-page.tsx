import type { BoardId, ColumnId, TaskId } from "@audit/domain/ids"
import { shortTaskRef } from "@audit/domain/projects/refs"
import type { ProjectSummary } from "@audit/domain/projects/schema"
import { Banner } from "@audit/kit/banner"
import { Button, IconButton } from "@audit/kit/button"
import { EmptyState, ErrorState } from "@audit/kit/empty"
import { page } from "@audit/kit/recipes.ts"
import { announce } from "@audit/web-core/announce"
import { deleteTasksLater } from "@audit/web-core/board/delete-later"
import { bulkActionMutation } from "@audit/web-core/board/mutations"
import { labelsQuery, membersQuery, savedFiltersQuery, sessionQuery } from "@audit/web-core/queries"
import { projectTaskListQuery, syncProjectListRow } from "@audit/web-core/tasks/mine"
import { priorityNames } from "@audit/web-core/tasks/labels"
import { countActiveFilters, PRIORITY_ORDER } from "@audit/web-core/tasks/search"
import { toast } from "@audit/web-core/toast"
import type { TaskCard } from "@audit/domain/tasks/schema"
import type { MenuEntry } from "@audit/kit/menu"
import { t } from "@lingui/core/macro"
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/solid-query"
import Group from "lucide-solid/icons/group"
import List from "lucide-solid/icons/list"
import Plus from "lucide-solid/icons/plus"
import X from "lucide-solid/icons/x"
import { createEffect, createMemo, createSignal, Show, type Accessor } from "solid-js"
import { BoardHeader, type HeaderData } from "../board/board-header.tsx"
import { createViewDialogs } from "../board/board-dialogs.tsx"
import { createBoardKeyboard } from "../board/board-keyboard.ts"
import { createBoardPanel, numberedTasks } from "../board/board-panel.tsx"
import {
  filtersOf,
  listOrderOf,
  patched,
  type BoardSearch,
  type SearchPatch,
} from "../board/board-search.ts"
import { createBoardSelection } from "../board/board-selection.ts"
import { BulkBar } from "../board/bulk-bar.tsx"
import { boardColumnsQuery } from "../board/columns-query.ts"
import { NewTaskDialog } from "../board/new-task-dialog.tsx"
import { useFilterTags } from "../board/task-filters.ts"
import { createTaskMenu } from "../board/task-menu.tsx"
import { useOnline } from "../lib/reactive.ts"
import { projectRights, useProject } from "../projects/project-context.tsx"
import { useProjectTopBar } from "../projects/project-top-bar.tsx"
import { usePageTitle } from "../shell/page-title.ts"
import { usePaletteCommands } from "../shell/palette.tsx"
import { type RowGroup, useTaskRows } from "./list-data.ts"
import { TaskTable } from "./task-table.tsx"

export interface TaskListPageProps {
  readonly search: Accessor<BoardSearch>
  readonly setSearch: (next: BoardSearch, options?: { replace?: boolean }) => void
}

/** The project's tasks as a table, or why there are none. */
export const TaskListPage = (props: TaskListPageProps) => {
  const project = useProject()
  const [openTitle, setOpenTitle] = createSignal<string>()
  usePageTitle(() => openTitle() ?? t`${project().name!} list`)
  return (
    <Show
      when={project().defaultBoardId}
      keyed
      fallback={
        <div class={page.frame}>
          <EmptyState
            page
            icon={List}
            title={t`This project has no tasks yet`}
            description={t`Its tasks live on a board; ask a project manager to add one.`}
          />
        </div>
      }
    >
      {(boardId) => (
        <ListScreen {...props} project={project()} boardId={boardId} onTitle={setOpenTitle} />
      )}
    </Show>
  )
}

const ListScreen = (
  props: TaskListPageProps & {
    project: ProjectSummary
    boardId: BoardId
    onTitle: (title: string | undefined) => void
  },
) => {
  const queryClient = useQueryClient()
  const online = useOnline()
  const rights = () => projectRights(props.project)
  const editable = () => rights().write && online()
  const update = (patch: SearchPatch, replace = false) =>
    props.setSearch(patched(props.search(), patch), { replace })
  // The order and the grouping are how the list is laid out, not filters: they stay.
  const clear = () =>
    props.setSearch({
      ...(props.search().sort === undefined ? {} : { sort: props.search().sort }),
      ...(props.search().sortDir === undefined ? {} : { sortDir: props.search().sortDir }),
      ...(props.search().groupBy === undefined ? {} : { groupBy: props.search().groupBy }),
    })
  const newTask = () => update({ new: "task" })

  const filters = createMemo(() => filtersOf(props.search()), undefined, {
    equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  })
  const order = createMemo(() => listOrderOf(props.search()), undefined, {
    equals: (a, b) => a.sort === b.sort && a.dir === b.dir,
  })
  const filtered = () => countActiveFilters(filters()) > 0
  const session = useQuery(() => ({ ...sessionQuery, enabled: false }))
  const members = useQuery(() => membersQuery)
  const labels = useQuery(() => labelsQuery(props.project.id))
  const savedViews = useQuery(() => savedFiltersQuery(props.project.id))
  const tags = useFilterTags(() => filters().tag !== undefined)
  const columns = useQuery(() => boardColumnsQuery(props.boardId))
  const groupBy = () => {
    const by = props.search().groupBy
    return by === "none" ? undefined : by
  }
  /**
   * Each row's group. A task with several assignees or labels is under the first of them by name,
   * so it is one row; tasks with none come last.
   */
  const groupOf = createMemo((): ((task: TaskCard) => RowGroup) | undefined => {
    const by = groupBy()
    if (by === undefined) return undefined
    if (by === "column") {
      const list = columns.data?.columns ?? []
      const at = new Map(list.map((column, index) => [column.id as string, index]))
      return (task) => ({
        key: task.columnId,
        label: list[at.get(task.columnId) ?? -1]?.name ?? "",
        rank: at.get(task.columnId) ?? list.length,
      })
    }
    if (by === "priority") {
      const names = priorityNames()
      return (task) => ({
        key: task.priority,
        label: names[task.priority],
        rank: PRIORITY_ORDER.indexOf(task.priority),
      })
    }
    const named =
      by === "assignee"
        ? (members.data ?? []).map((member) => ({ id: member.userId, name: member.displayName }))
        : (labels.data ?? []).map((label) => ({ id: label.id, name: label.name }))
    const sorted = named.toSorted((a, b) => a.name.localeCompare(b.name))
    const rank = new Map(sorted.map((entry, index) => [entry.id as string, index]))
    const none = by === "assignee" ? t`Unassigned` : t`No label`
    return (task) => {
      const ids: ReadonlyArray<string> = by === "assignee" ? task.assignees : task.labels
      let first: number | undefined
      for (const id of ids) {
        const at = rank.get(id)
        if (at !== undefined && (first === undefined || at < first)) first = at
      }
      const entry = first === undefined ? undefined : sorted[first]
      return entry === undefined
        ? { key: "none", label: none, rank: sorted.length }
        : { key: entry.id, label: entry.name, rank: first! }
    }
  })
  const rows = useTaskRows(
    () => projectTaskListQuery(props.project.id, filters(), order()),
    (task) => shortTaskRef(task.number),
    groupOf,
  )
  // Grouped, every row is in: a page still to come could add to any group.
  createEffect(() => {
    if (groupBy() !== undefined && rows.hasMore() && !rows.loadingMore()) rows.loadMore()
  })
  const groupEntries = (): ReadonlyArray<MenuEntry> => [
    {
      type: "submenu",
      label: t`Group by`,
      icon: Group,
      entries: [
        {
          type: "radio",
          value: groupBy() ?? "none",
          options: [
            { value: "none", label: t`No grouping` },
            { value: "column", label: t`Status` },
            { value: "assignee", label: t`Assignee` },
            { value: "priority", label: t`Priority` },
            { value: "label", label: t`Label` },
          ],
          onChange: (value) =>
            update(
              { groupBy: value === "none" ? undefined : (value as BoardSearch["groupBy"]) },
              true,
            ),
          closeOnSelect: true,
        },
      ],
    },
  ]
  // Tasks of the project's other boards: their columns too, asked for once such a row is in.
  const otherBoards = createMemo(
    () => [
      ...new Set(
        rows
          .rows()
          .map((task) => task.boardId)
          .filter((board) => board !== props.boardId),
      ),
    ],
    undefined,
    { equals: (a, b) => a.length === b.length && a.every((board, at) => board === b[at]) },
  )
  const otherColumns = useQueries(() => ({
    queries: otherBoards().map((board) => boardColumnsQuery(board)),
  }))
  const columnNames = createMemo(
    () =>
      new Map(
        [columns, ...otherColumns].flatMap((board) =>
          board.isSuccess
            ? board.data.columns.map((column) => [column.id as string, column.name] as const)
            : [],
        ),
      ),
  )
  const memberNames = createMemo(
    () =>
      new Map((members.data ?? []).map((member) => [member.userId as string, member.displayName])),
  )
  const labelNames = createMemo(
    () => new Map((labels.data ?? []).map((label) => [label.id as string, label.name])),
  )
  const header: HeaderData = {
    me: () => session.data?.userId,
    filters,
    filtered,
    shown: rows.total,
    // The project without filters: its board's columns, counted.
    all: () =>
      filtered() && columns.isSuccess
        ? columns.data.columns.reduce((sum, column) => sum + column.taskCount, 0) -
          rows.waitingCount()
        : rows.total(),
    members,
    labels,
    savedViews,
    tags,
  }
  const views = createViewDialogs({
    projectId: () => props.project.id,
    view: () => props.search().view,
    filters,
    filtered,
    savedViews: () => savedViews.data ?? [],
    update,
    clear,
  })

  const selection = createBoardSelection({ key: `list.${props.boardId}` }, rows)
  const keyboard = createBoardKeyboard({
    data: rows,
    selection,
    reorder: { moving: new Set() },
    editable,
    newTask,
  })
  const panel = createBoardPanel({
    tasks: numberedTasks({
      project: props.project,
      search: props.search,
      go: (task, replace) => update({ task, comment: undefined }, replace),
      members: () => members.data ?? [],
      labels: () => labels.data ?? [],
      columns: () => columns.data?.columns ?? [],
    }),
    data: rows,
    selection,
    onTitle: (title) => props.onTitle(title),
  })

  const bulk = useMutation(() => bulkActionMutation(queryClient, props.boardId))
  const move = (ids: ReadonlyArray<string>, columnId: string) => {
    const name = columnNames().get(columnId) ?? ""
    bulk.mutate({ _tag: "move", taskIds: ids as Array<TaskId>, columnId: columnId as ColumnId })
    announce(
      ids.length === 1
        ? t`Moved ${rows.taskName(ids[0] ?? "")} to ${name}.`
        : t`Moved ${ids.length} tasks to ${name}.`,
    )
  }
  const moveSelected = (columnId: string) => {
    const ids = [...selection.selected()]
    selection.clear()
    move(ids, columnId)
  }
  const menu = createTaskMenu({
    data: () => ({ session, members, tasks: rows.tasks, taskName: rows.taskName }),
    editable,
    labels: () => labels.data,
    mixed: () => false,
    selection: () => selection,
    keyboard: () => keyboard,
    onOpen: panel.open,
    move: {
      targets: () => columns.data?.columns ?? [],
      current: (task) => task.columnId,
      to: move,
    },
  })

  usePaletteCommands(() => [
    ...(editable()
      ? [
          {
            id: "create-task",
            label: t`Create task`,
            icon: Plus,
            shortcut: "N",
            keywords: [t`New task`],
            onSelect: newTask,
          },
        ]
      : []),
    ...(filtered()
      ? [{ id: "clear-filters", label: t`Clear filters`, icon: X, onSelect: clear }]
      : []),
  ])
  useProjectTopBar({
    project: () => props.project,
    page: () => t`List`,
    path: () => "list",
    actions: () => (
      <Show when={editable()}>
        <IconButton
          class="md:hidden"
          variant="primary"
          label={t`New task`}
          icon={Plus}
          tooltip={false}
          onClick={newTask}
        />
      </Show>
    ),
  })

  return (
    <div
      class="flex min-h-0 flex-1 flex-col short:flex-none"
      onFocusIn={keyboard.onFocusIn}
      onFocusOut={keyboard.onFocusOut}
      style={{ "padding-inline-end": panel.room() === 0 ? undefined : `${panel.room()}px` }}
    >
      <BoardHeader
        project={props.project}
        boardId={props.boardId}
        label={t`${props.project.name!} list`}
        searchLabel={t`Search this list`}
        search={props.search()}
        setSearch={props.setSearch}
        update={update}
        data={header}
        ready={rows.ready()}
        dialogs={views}
        editable={editable()}
        online={online()}
        phone={panel.phone()}
        cover={panel.cover()}
        viewEntries={groupEntries()}
      />
      <Show when={props.project.status === "archived"}>
        <div class="px-4 pt-3 md:px-8 lg:px-10">
          <Banner tone="info" title={t`This project is archived`}>
            {t`Its tasks can be read but not changed.`}
          </Banner>
        </div>
      </Show>
      <Show
        when={!rows.failed()}
        fallback={
          <div class={page.frame}>
            <ErrorState
              title={t`The list could not load`}
              description={t`Check your connection and try again.`}
              onRetry={rows.refetch}
            />
          </div>
        }
      >
        <TaskTable
          label={t`Tasks of ${props.project.name!}`}
          rows={rows}
          order={order()}
          onOrder={(next) => update({ sort: next.sort, sortDir: next.dir }, true)}
          status={(task) => columnNames().get(task.columnId) ?? ""}
          memberName={(id) => memberNames().get(id) ?? "?"}
          labelName={(id) => labelNames().get(id)}
          openKey={props.search().task}
          keyOf={(task) => task.number}
          onOpen={panel.open}
          selection={selection}
          keyboard={keyboard}
          editable={editable()}
          menu={menu}
          groupOf={groupOf()}
          empty={
            <Show
              when={filtered()}
              fallback={
                <EmptyState
                  icon={List}
                  title={t`No tasks yet`}
                  description={t`Tasks added to the board show here.`}
                />
              }
            >
              <EmptyState
                icon={List}
                title={t`No tasks match these filters.`}
                actions={<Button onClick={clear}>{t`Clear filters`}</Button>}
              />
            </Show>
          }
        />
      </Show>
      <BulkBar
        data={{
          members,
          memberNames,
          taskName: rows.taskName,
          tasks: rows.tasks,
          bulk: (action) => bulk.mutateAsync(action),
        }}
        selection={selection}
        targets={columns.data?.columns ?? []}
        onMove={moveSelected}
        onDelete={(ids, label) => {
          keyboard.leave(ids)
          deleteTasksLater(queryClient, ids, label)
        }}
        editable={editable()}
        labels={labels.data}
        unit="row"
      />
      {panel.element}
      {views.element}
      <NewTaskDialog
        open={props.search().new === "task" && rights().write}
        online={online()}
        onOpenChange={(open) => {
          if (!open) update({ new: undefined }, true)
        }}
        boardId={props.boardId}
        columns={columns.data?.columns ?? []}
        members={members.data ?? []}
        onCreated={(task) => {
          void syncProjectListRow(queryClient, props.project.id, props.boardId, task.id)
          toast({
            title: t`Added ${shortTaskRef(task.number)}`,
            description: task.title,
            action: {
              label: t`Open`,
              onClick: () => update({ task: task.number, comment: undefined }),
            },
          })
        }}
      />
    </div>
  )
}
