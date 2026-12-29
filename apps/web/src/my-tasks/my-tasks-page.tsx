import type { BoardId, TaskId, UserId } from "@audit/domain/ids"
import type { ColumnCategory } from "@audit/domain/projects/schema"
import { type MyTasksFilter, RECENT_SETTLED_DAYS } from "@audit/domain/tasks/schema"
import { Button, IconButton } from "@audit/kit/button"
import { SegmentedControl } from "@audit/kit/choice"
import { EmptyState, ErrorState } from "@audit/kit/empty"
import { FilterBar, type ActiveFilters } from "@audit/kit/filter-bar"
import { PageHeader } from "@audit/kit/page"
import { page } from "@audit/kit/recipes.ts"
import { deleteTasksLater } from "@audit/web-core/board/delete-later"
import { locate } from "@audit/web-core/board/model"
import { bulkActionMutation } from "@audit/web-core/board/mutations"
import { labelsQuery, membersQuery, projectsQuery, sessionQuery } from "@audit/web-core/queries"
import { subscribeScopes } from "@audit/web-core/realtime/scopes"
import { categoryNames } from "@audit/web-core/tasks/labels"
import {
  ANYONE,
  myListOrder,
  type MyTasksLayout,
  type MyTasksSearch,
  myTasksFilterOf,
  myTasksListQuery,
  readMyTasksLayout,
  syncMyTask,
  writeMyTasksLayout,
} from "@audit/web-core/tasks/mine"
import { CATEGORY_ORDER, countActiveFilters } from "@audit/web-core/tasks/search"
import { toast } from "@audit/web-core/toast"
import { plural, t } from "@lingui/core/macro"
import { useMutation, useQuery, useQueryClient } from "@tanstack/solid-query"
import CircleCheck from "lucide-solid/icons/circle-check"
import Columns3 from "lucide-solid/icons/columns-3"
import List from "lucide-solid/icons/list"
import Plus from "lucide-solid/icons/plus"
import X from "lucide-solid/icons/x"
import {
  createEffect,
  createMemo,
  createSignal,
  Match,
  onCleanup,
  Show,
  Switch,
  type Accessor,
} from "solid-js"
import { BoardGrid } from "../board/board-grid.tsx"
import { createBoardKeyboard } from "../board/board-keyboard.ts"
import { createBoardPanel, type PanelTasks, tasksById } from "../board/board-panel.tsx"
import { createBoardSelection, scrollMotion } from "../board/board-selection.ts"
import { BulkBar } from "../board/bulk-bar.tsx"
import { ColumnStrip } from "../board/column-strip.tsx"
import { boardColumnsQuery } from "../board/columns-query.ts"
import { createBoardDrag } from "../board/drag.ts"
import { NewTaskDialog } from "../board/new-task-dialog.tsx"
import {
  activeTaskFilters,
  assigneeOptions,
  createSearchText,
  taskFilters,
  taskFiltersPatch,
  useFilterTags,
} from "../board/task-filters.ts"
import { useOnline } from "../lib/reactive.ts"
import { projectRights } from "../projects/project-context.tsx"
import { usePageTitle } from "../shell/page-title.ts"
import { usePaletteCommands } from "../shell/palette.tsx"
import { useTopBar } from "../shell/top-bar.tsx"
import { useTaskRows } from "../task-list/list-data.ts"
import { createTaskMenu } from "../board/task-menu.tsx"
import { TaskTable } from "../task-list/task-table.tsx"
import { boardTargets, FOLDED_CATEGORIES, moveToCategory, useMyTasksData } from "./my-tasks-data.ts"

export interface MyTasksPageProps {
  readonly search: Accessor<MyTasksSearch>
  readonly setSearch: (next: MyTasksSearch, options?: { replace?: boolean }) => void
}

type Patch = { readonly [Key in keyof MyTasksSearch]?: MyTasksSearch[Key] | undefined }

/**
 * Tasks across every project the person may see, theirs by default: a board whose columns are
 * the column categories, or a list. Filters, the layout and the open task are in the address.
 */
export const MyTasksPage = (props: MyTasksPageProps) => {
  const queryClient = useQueryClient()
  const online = useOnline()
  const [openTitle, setOpenTitle] = createSignal<string>()
  usePageTitle(() => openTitle() ?? t`My tasks`)
  const session = useQuery(() => ({ ...sessionQuery, enabled: false }))
  const me = () => session.data?.userId
  const projects = useQuery(() => projectsQuery)
  const members = useQuery(() => membersQuery)
  const tags = useFilterTags(() => props.search().tag !== undefined)

  const update = (patch: Patch, replace = false) => {
    const next: Record<string, unknown> = { ...props.search() }
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) delete next[key]
      else next[key] = value
    }
    props.setSearch(next as MyTasksSearch, { replace })
  }
  const filter = createMemo(() => myTasksFilterOf(props.search(), me()), undefined, {
    equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  })
  const filtered = () => {
    const {
      assigneeId,
      projectId,
      layout: _l,
      task: _t,
      comment: _c,
      new: _n,
      sort: _s,
      sortDir: _d,
      ...rest
    } = props.search()
    return assigneeId !== undefined || projectId !== undefined || countActiveFilters(rest) > 0
  }
  const clear = () => {
    const { layout, sort, sortDir } = props.search()
    props.setSearch({
      ...(layout === undefined ? {} : { layout }),
      ...(sort === undefined ? {} : { sort }),
      ...(sortDir === undefined ? {} : { sortDir }),
    })
  }
  const layout = (): MyTasksLayout => props.search().layout ?? readMyTasksLayout()
  const setLayout = (next: MyTasksLayout) => {
    writeMyTasksLayout(next)
    update({ layout: next })
  }
  const newTask = () => update({ new: "task" })
  // Who may add a task somewhere: any project they may write in.
  const writableProjects = createMemo(() =>
    (projects.data ?? []).filter(
      (project) =>
        !project.metadataOnly &&
        project.status === "active" &&
        project.defaultBoardId !== null &&
        projectRights(project).write,
    ),
  )
  const editable = () => online()

  usePaletteCommands(() => [
    ...(writableProjects().length > 0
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
    actions: () => (
      <Show when={writableProjects().length > 0}>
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
    phone: { title: t`My tasks` },
  })

  // Filters: only projects and people this person may see are offered.
  const search = createSearchText(
    () => props.search().text,
    (text) => update({ text }, true),
  )
  const visibleProjects = createMemo(() =>
    (projects.data ?? []).filter(
      (project) => !project.metadataOnly && project.status !== "deleted" && project.slug !== null,
    ),
  )
  // Task changes reach the projects' subscribers: My tasks follows every project it may show.
  createEffect(() => {
    const scopes = visibleProjects().map((project) => `project:${project.id}`)
    onCleanup(subscribeScopes(scopes))
  })
  const projectNames = createMemo(
    () => new Map(visibleProjects().map((project) => [project.id as string, project.name ?? ""])),
  )
  // Labels belong to one project: offered once a project is chosen. Neither they nor the new task's
  // columns are read while pending: that would take the whole page off the screen.
  const labels = useQuery(() => ({
    ...labelsQuery(props.search().projectId ?? ("" as never)),
    enabled: props.search().projectId !== undefined,
  }))
  const activeFilters = (): ActiveFilters => {
    const current = props.search()
    const assignee = current.assigneeId === ANYONE ? undefined : (current.assigneeId ?? me())
    return {
      project: current.projectId === undefined ? [] : [current.projectId],
      assignee: assignee === undefined ? [] : [assignee],
      ...activeTaskFilters(current),
    }
  }
  const setFilters = (next: ActiveFilters) => {
    const assignee = next["assignee"]?.[0]
    const project = next["project"]?.[0]
    const changed = project !== props.search().projectId
    update({
      ...taskFiltersPatch(next),
      projectId: project as MyTasksSearch["projectId"],
      // A label belongs to one project.
      ...(changed ? { labelId: undefined } : {}),
      assigneeId:
        assignee === undefined ? ANYONE : assignee === me() ? undefined : (assignee as UserId),
    })
  }

  const [count, setCount] = createSignal<{ total: number; open?: number }>()
  const [newProject, setNewProject] = createSignal("")
  const chosenProject = () =>
    writableProjects().find((project) => project.id === (newProject() || props.search().projectId))
  const newColumns = useQuery(() => ({
    ...boardColumnsQuery((chosenProject()?.defaultBoardId ?? "") as BoardId),
    enabled: chosenProject() !== undefined && props.search().new === "task",
  }))

  const panelTasks = tasksById({
    search: props.search,
    go: (task, replace) => update({ task, comment: undefined }, replace),
    members: () => members.data ?? [],
  })
  const projectName = (task: { readonly projectId: string }) =>
    projectNames().get(task.projectId) || t`Private project`

  return (
    <div class="flex min-h-0 flex-1 flex-col short:flex-none">
      <div class="@container px-4 py-3 md:px-8 lg:px-10">
        <PageHeader
          size="compact"
          phoneTitle={false}
          title={t`My tasks`}
          count={(() => {
            const shown = count()
            if (shown === undefined) return undefined
            // Open tasks, as home counts them, while any are shown; done ones are folded away.
            return shown.open !== undefined && shown.open > 0
              ? plural(shown.open, { one: "# open", other: "# open" })
              : plural(shown.total, { one: "# task", other: "# tasks" })
          })()}
          // The layout switch beside New task: in the toolbar it wrapped to a row of its own.
          actions={
            <>
              <SegmentedControl
                label={t`Layout`}
                iconOnly
                value={layout()}
                onChange={(value) => setLayout(value as MyTasksLayout)}
                options={[
                  { value: "board", label: t`Board`, icon: Columns3 },
                  { value: "list", label: t`List`, icon: List },
                ]}
              />
              <Show when={writableProjects().length > 0}>
                {/* As on the board: short of room, the button keeps its icon only. */}
                <Button
                  variant="primary"
                  icon={Plus}
                  class="max-md:hidden @max-header-label:hidden"
                  onClick={newTask}
                >
                  {t`New task`}
                </Button>
                <IconButton
                  variant="primary"
                  icon={Plus}
                  label={t`New task`}
                  class="max-md:hidden @header-label:hidden"
                  onClick={newTask}
                />
              </Show>
            </>
          }
          toolbar={
            <FilterBar
              search={search.text()}
              onSearchChange={search.type}
              searchLabel={t`Search my tasks`}
              searchPlaceholder={t`Search tasks`}
              filters={[
                {
                  id: "project",
                  label: t`Project`,
                  single: true,
                  options: visibleProjects().map((project) => ({
                    value: project.id,
                    label: project.name ?? project.slug!,
                  })),
                },
                {
                  id: "assignee",
                  label: t`Assignee`,
                  single: true,
                  options: assigneeOptions(members.data ?? [], me()),
                },
                ...taskFilters({
                  tags: tags.tags.data ?? [],
                  labels:
                    props.search().projectId === undefined
                      ? []
                      : ((labels.isPending ? undefined : labels.data) ?? []),
                }),
              ]}
              active={activeFilters()}
              onActiveChange={setFilters}
              onMenuOpen={tags.want}
              searchWidth="fixed"
              size="base"
            />
          }
        />
      </div>
      <Switch>
        <Match when={layout() === "board"}>
          <MyTasksBoard
            {...props}
            filter={filter}
            filtered={filtered}
            clear={clear}
            update={update}
            editable={editable}
            newTask={newTask}
            panel={panelTasks}
            projectName={projectName}
            onCount={setCount}
            onTitle={setOpenTitle}
          />
        </Match>
        <Match when={layout() === "list"}>
          <MyTasksList
            {...props}
            filter={filter}
            filtered={filtered}
            clear={clear}
            update={update}
            editable={editable}
            newTask={newTask}
            panel={panelTasks}
            projectName={projectName}
            onCount={setCount}
            onTitle={setOpenTitle}
          />
        </Match>
      </Switch>
      <NewTaskDialog
        open={props.search().new === "task" && writableProjects().length > 0}
        online={online()}
        assignee={me()}
        onOpenChange={(open) => {
          if (!open) update({ new: undefined }, true)
        }}
        project={{
          value: chosenProject()?.id ?? "",
          options: writableProjects().map((project) => ({
            value: project.id,
            label: project.name ?? project.slug!,
          })),
          onChange: setNewProject,
        }}
        boardId={(chosenProject()?.defaultBoardId ?? "") as BoardId}
        columns={(newColumns.isPending ? undefined : newColumns.data)?.columns ?? []}
        members={members.data ?? []}
        onCreated={(task) => {
          void syncMyTask(queryClient, task.id)
          toast({
            title: t`Added ${task.ref ?? ""}`,
            description: task.title,
            action: {
              label: t`Open`,
              onClick: () => update({ task: task.id, comment: undefined }),
            },
          })
        }}
      />
    </div>
  )
}

interface LayoutProps extends MyTasksPageProps {
  readonly filter: Accessor<MyTasksFilter>
  readonly filtered: Accessor<boolean>
  readonly clear: () => void
  readonly update: (patch: Patch, replace?: boolean) => void
  readonly editable: Accessor<boolean>
  readonly newTask: () => void
  readonly panel: PanelTasks
  readonly projectName: (task: { readonly projectId: string }) => string
  /** How many tasks show; on the board also how many of them are open. */
  readonly onCount: (count: { total: number; open?: number } | undefined) => void
  readonly onTitle: (title: string | undefined) => void
}

/** No tasks: none match the filters, or none at all. */
const Empty = (props: { filtered: boolean; clear: () => void }) => (
  <Show
    when={props.filtered}
    fallback={
      <EmptyState
        icon={CircleCheck}
        title={t`Nothing assigned to you`}
        description={t`Tasks assigned to you in any project show here.`}
      />
    }
  >
    <EmptyState
      icon={CircleCheck}
      title={t`No tasks match these filters.`}
      actions={<Button onClick={props.clear}>{t`Clear filters`}</Button>}
    />
  </Show>
)

/** My tasks by column category: the board's grid, drag, keys, selection and panel. */
const MyTasksBoard = (props: LayoutProps) => {
  const queryClient = useQueryClient()
  const data = useMyTasksData(props.filter, props.filtered)
  const selection = createBoardSelection({ key: "my-tasks", folded: FOLDED_CATEGORIES }, data)
  const moving = new Set<string>()
  // Cards this page moves itself: the keys do not say they moved away under the person. Marked
  // before the move, whose cache write redraws the lanes at once.
  const moveTo = (ids: ReadonlyArray<string>, category: string) => {
    for (const id of ids) moving.add(id)
    const { moved, done } = data.moveTo(ids, category)
    for (const id of ids) if (!moved.includes(id)) moving.delete(id)
    void done.finally(() => moved.forEach((id) => moving.delete(id)))
    return moved
  }
  const drag = createBoardDrag({
    lanes: data.lanes,
    collapsed: selection.collapsed,
    selected: selection.selected,
    columnName: (id) => data.column(id)?.name ?? "",
    columnSize: (id) => data.column(id)?.taskCount ?? 0,
    taskName: data.taskName,
    board: selection.board,
    // The order inside a category is by due date and priority, not by hand: only a drop on
    // another category moves anything.
    drop: (ids, over, mode) => {
      const others = ids.filter((id) => locate(data.lanes(), id) !== over.column)
      const moved = others.length === 0 ? [] : moveTo(others, over.column)
      if (ids.length > 1) selection.clear()
      // The keyboard stays on the card it carried, in its new column or (refused) its old one.
      const first = ids[0]
      if (mode === "keyboard" && first !== undefined)
        selection.focusCard(first, "grip", moved.includes(first) ? over.column : undefined)
    },
  })
  const reorder = {
    drag,
    moving,
    moveTo: (ids: ReadonlyArray<string>, category: string) => {
      const first = ids[0]
      const moved = moveTo(ids, category)
      if (first !== undefined)
        selection.focusCard(first, "title", moved.includes(first) ? category : undefined)
    },
  }
  const keyboard = createBoardKeyboard({
    data,
    selection,
    reorder,
    editable: props.editable,
    newTask: props.newTask,
  })
  const panel = createBoardPanel({
    tasks: props.panel,
    data,
    selection,
    onTitle: props.onTitle,
  })
  createEffect(() =>
    props.onCount(
      data.view.data === undefined ? undefined : { total: data.shown(), open: data.open() },
    ),
  )

  return (
    <div
      class="flex min-h-0 flex-1 flex-col short:flex-none"
      onFocusIn={keyboard.onFocusIn}
      onFocusOut={keyboard.onFocusOut}
      style={{ "padding-inline-end": panel.room() === 0 ? undefined : `${panel.room()}px` }}
    >
      <Show
        when={!(data.view.isError && data.view.data === undefined)}
        fallback={
          <div class={page.frame}>
            <ErrorState
              title={t`Your tasks could not load`}
              description={t`Check your connection and try again.`}
              onRetry={() => void data.view.refetch()}
            />
          </div>
        }
      >
        <Show when={data.view.data !== undefined}>
          <ColumnStrip
            columns={data.columns()}
            board={selection.board}
            onJump={(columnId) => {
              selection
                .board()
                ?.querySelector<HTMLElement>(`[data-column-id="${columnId}"]`)
                ?.scrollIntoView({ inline: "start", block: "nearest", behavior: scrollMotion() })
              const first = data.lanes()[columnId]?.[0]
              if (first !== undefined) selection.focusCard(first, "title", columnId)
            }}
          />
          <div class="relative flex min-h-0 flex-1 flex-col short:flex-none">
            <Show when={data.shown() === 0 && !data.view.isPlaceholderData}>
              <div class="absolute inset-x-0 top-16 z-10 flex justify-center px-4">
                <div class="rounded-lg bg-surface px-6 shadow-lg ring-1 ring-line">
                  <Empty filtered={props.filtered()} clear={props.clear} />
                </div>
              </div>
            </Show>
            <BoardGrid
              data={data}
              openKey={props.search().task}
              keyOf={(task) => task.id}
              onOpen={panel.open}
              projectName={props.projectName}
              columnNote={(column) =>
                FOLDED_CATEGORIES.includes(column.category)
                  ? plural(RECENT_SETTLED_DAYS, {
                      one: "Changed in the last day",
                      other: "Changed in the last # days",
                    })
                  : undefined
              }
              dim={data.view.isPlaceholderData}
              selection={selection}
              reorder={reorder}
              keyboard={keyboard}
              editable={props.editable()}
              writable={false}
              online={props.editable()}
            />
          </div>
        </Show>
      </Show>
      <BulkBar
        data={data}
        selection={selection}
        targets={data.columns()}
        onMove={(category) => {
          const ids = [...selection.selected()]
          selection.clear()
          reorder.moveTo(ids, category)
        }}
        onDelete={(ids, label) => {
          keyboard.leave(ids)
          deleteTasksLater(queryClient, ids, label)
        }}
        editable={props.editable()}
      />
      {panel.element}
    </div>
  )
}

/** My tasks as a table, sorted by the server; the same table as a project's list. */
const MyTasksList = (props: LayoutProps) => {
  const queryClient = useQueryClient()
  const order = createMemo(() => myListOrder(props.search()), undefined, {
    equals: (a, b) => a.sort === b.sort && a.dir === b.dir,
  })
  const rows = useTaskRows(
    () => myTasksListQuery(props.filter(), order()),
    (task) => task.ref ?? `#${task.number}`,
  )
  const members = useQuery(() => membersQuery)
  const memberNames = createMemo(
    () =>
      new Map((members.data ?? []).map((member) => [member.userId as string, member.displayName])),
  )
  const bulk = useMutation(() => bulkActionMutation(queryClient, null))
  const selection = createBoardSelection({ key: "my-tasks.list" }, rows)
  const keyboard = createBoardKeyboard({
    data: rows,
    selection,
    reorder: { moving: new Set() },
    editable: props.editable,
    newTask: props.newTask,
  })
  const panel = createBoardPanel({
    tasks: props.panel,
    data: rows,
    selection,
    onTitle: props.onTitle,
  })
  createEffect(() => props.onCount(rows.ready() ? { total: rows.total() } : undefined))
  const categories = () =>
    CATEGORY_ORDER.map((category) => ({ id: category, name: categoryNames()[category] }))
  const move = (ids: ReadonlyArray<string>, category: string) => {
    const cards = ids.flatMap((id) => rows.tasks().get(id) ?? [])
    const filter = props.filter()
    // Where each task goes in its own project: its board's columns say.
    void boardTargets(queryClient, cards).then(
      (targets) =>
        moveToCategory(queryClient, {
          cards,
          category: category as ColumnCategory,
          targets,
          filter,
        }),
      () => toast({ tone: "error", title: t`Could not move the tasks.` }),
    )
  }
  const session = useQuery(() => ({ ...sessionQuery, enabled: false }))
  const menu = createTaskMenu({
    data: () => ({ session, members, tasks: rows.tasks, taskName: rows.taskName }),
    editable: props.editable,
    // Labels are a project's: where projects mix, the bulk bar has none either.
    labels: () => undefined,
    mixed: () => true,
    selection: () => selection,
    keyboard: () => keyboard,
    onOpen: panel.open,
    move: { targets: categories, current: (task) => task.columnCategory, to: move },
  })

  return (
    <div
      class="flex min-h-0 flex-1 flex-col short:flex-none"
      onFocusIn={keyboard.onFocusIn}
      onFocusOut={keyboard.onFocusOut}
      style={{ "padding-inline-end": panel.room() === 0 ? undefined : `${panel.room()}px` }}
    >
      <Show
        when={!rows.failed()}
        fallback={
          <div class={page.frame}>
            <ErrorState
              title={t`Your tasks could not load`}
              description={t`Check your connection and try again.`}
              onRetry={rows.refetch}
            />
          </div>
        }
      >
        <TaskTable
          label={t`My tasks`}
          rows={rows}
          order={order()}
          onOrder={(next) => props.update({ sort: next.sort, sortDir: next.dir }, true)}
          status={(task) => categoryNames()[task.columnCategory]}
          projectName={props.projectName}
          memberName={(id) => memberNames().get(id) ?? "?"}
          labelName={() => undefined}
          openKey={props.search().task}
          keyOf={(task) => task.id}
          onOpen={panel.open}
          selection={selection}
          keyboard={keyboard}
          editable={props.editable()}
          menu={menu}
          empty={<Empty filtered={props.filtered()} clear={props.clear} />}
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
        targets={categories()}
        onMove={(category) => {
          const ids = [...selection.selected()]
          selection.clear()
          move(ids, category)
        }}
        onDelete={(ids, label) => {
          keyboard.leave(ids)
          deleteTasksLater(queryClient, ids as TaskId[], label)
        }}
        editable={props.editable()}
      />
      {panel.element}
    </div>
  )
}
