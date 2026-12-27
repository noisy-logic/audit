import type { BoardId, ColumnId, TaskId } from "@audit/domain/ids"
import { shortTaskRef } from "@audit/domain/projects/refs"
import type { ProjectSummary } from "@audit/domain/projects/schema"
import { Banner } from "@audit/kit/banner"
import { Button, IconButton } from "@audit/kit/button"
import { EmptyState, ErrorState } from "@audit/kit/empty"
import { Breadcrumbs } from "@audit/kit/page"
import { page } from "@audit/kit/recipes.ts"
import { announce } from "@audit/web-core/announce"
import { deleteTasksLater } from "@audit/web-core/board/delete-later"
import { bulkActionMutation } from "@audit/web-core/board/mutations"
import { projectSwitcher } from "@audit/web-core/project-path"
import {
  labelsQuery,
  membersQuery,
  projectsQuery,
  savedFiltersQuery,
  sessionQuery,
} from "@audit/web-core/queries"
import { pinnedProjects, setPinned } from "@audit/web-core/sidebar"
import { tagTreeQuery } from "@audit/web-core/tags/queries"
import { type ListSort, projectTaskListQuery, syncProjectListRow } from "@audit/web-core/tasks/mine"
import { countActiveFilters } from "@audit/web-core/tasks/search"
import { toast } from "@audit/web-core/toast"
import { t } from "@lingui/core/macro"
import { useMutation, useQuery, useQueryClient } from "@tanstack/solid-query"
import FolderKanban from "lucide-solid/icons/folder-kanban"
import List from "lucide-solid/icons/list"
import Plus from "lucide-solid/icons/plus"
import X from "lucide-solid/icons/x"
import { createMemo, createSignal, Show, type Accessor } from "solid-js"
import { BoardHeader, type HeaderData } from "../board/board-header.tsx"
import { createViewDialogs } from "../board/board-dialogs.tsx"
import { createBoardKeyboard } from "../board/board-keyboard.ts"
import { createBoardPanel } from "../board/board-panel.tsx"
import { filtersOf, patched, type BoardSearch, type SearchPatch } from "../board/board-search.ts"
import { createBoardSelection } from "../board/board-selection.ts"
import { BulkBar } from "../board/bulk-bar.tsx"
import { boardColumnsQuery } from "../board/columns-query.ts"
import { NewTaskDialog } from "../board/new-task-dialog.tsx"
import { numberedTasks } from "../board/panel-tasks.tsx"
import { fromStore, useOnline } from "../lib/reactive.ts"
import { projectRights, useProject } from "../projects/project-context.tsx"
import { usePageTitle } from "../shell/page-title.ts"
import { usePaletteCommands } from "../shell/palette.tsx"
import { useTopBar } from "../shell/top-bar.tsx"
import { useTaskRows } from "./list-data.ts"
import { TaskTable } from "./task-table.tsx"

export interface TaskListPageProps {
  readonly search: Accessor<BoardSearch>
  readonly setSearch: (next: BoardSearch, options?: { replace?: boolean }) => void
}

/** The list's order unless the address names one: the board's. */
export const listOrderOf = (search: BoardSearch): ListSort => ({
  sort: search.sort ?? "position",
  dir: search.sortDir ?? "asc",
})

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
  const clear = () =>
    props.setSearch({
      ...(props.search().sort === undefined ? {} : { sort: props.search().sort }),
      ...(props.search().sortDir === undefined ? {} : { sortDir: props.search().sortDir }),
    })
  const newTask = () => update({ new: "task" })

  const filters = createMemo(() => filtersOf(props.search()), undefined, {
    equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  })
  const order = createMemo(() => listOrderOf(props.search()), undefined, {
    equals: (a, b) => a.sort === b.sort && a.dir === b.dir,
  })
  const filtered = () => countActiveFilters(filters()) > 0
  const rows = useTaskRows(
    () => projectTaskListQuery(props.project.id, filters(), order()),
    (task) => shortTaskRef(task.number),
  )
  const session = useQuery(() => ({ ...sessionQuery, enabled: false }))
  const members = useQuery(() => membersQuery)
  const labels = useQuery(() => labelsQuery(props.project.id))
  const savedViews = useQuery(() => savedFiltersQuery(props.project.id))
  const tags = useQuery(() => tagTreeQuery)
  const columns = useQuery(() => boardColumnsQuery(props.boardId))
  const columnNames = createMemo(
    () =>
      new Map((columns.data?.columns ?? []).map((column) => [column.id as string, column.name])),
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
        ? columns.data.columns.reduce((sum, column) => sum + column.taskCount, 0)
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
      writable: () => rights().write,
      members: () => members.data ?? [],
      labels: () => labels.data ?? [],
      columns: () => columns.data?.columns ?? [],
    }),
    data: rows,
    selection,
    onTitle: (title) => props.onTitle(title),
  })

  const bulk = useMutation(() => bulkActionMutation(queryClient, props.boardId))
  const moveSelected = (columnId: string) => {
    const ids = [...selection.selected()] as Array<TaskId>
    const name = columnNames().get(columnId) ?? ""
    selection.clear()
    bulk.mutate({ _tag: "move", taskIds: ids, columnId: columnId as ColumnId })
    announce(
      ids.length === 1
        ? t`Moved ${rows.taskName(ids[0] ?? "")} to ${name}.`
        : t`Moved ${ids.length} tasks to ${name}.`,
    )
  }

  const projects = useQuery(() => projectsQuery)
  const switcher = createMemo(() =>
    projectSwitcher(projects.data ?? [], props.project.slug, "list"),
  )
  const pinned = fromStore(pinnedProjects)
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
  useTopBar({
    crumbs: () => (
      <Breadcrumbs
        label={t`Breadcrumb`}
        type={{ label: t`Projects`, href: "/projects", icon: FolderKanban }}
        object={props.project.name!}
        objectHref={`/p/${props.project.slug!}/board`}
        page={t`List`}
        siblings={switcher().siblings}
        jumpTo={switcher().jumpTo}
        switchLabel={t`Switch project`}
        starred={pinned().includes(props.project.id)}
        onStarredChange={(next) => setPinned(props.project.id, next)}
        starLabel={t`Pin to the sidebar`}
      />
    ),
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
    phone: {
      get title() {
        return props.project.name!
      },
      back: { label: t`Projects`, href: "/projects" },
    },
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
          onOpen={(task) => update({ task: task.number, comment: undefined })}
          selection={selection}
          keyboard={keyboard}
          editable={editable()}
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
        onDelete={(ids, label) => deleteTasksLater(queryClient, props.boardId, ids, label)}
        editable={editable()}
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
