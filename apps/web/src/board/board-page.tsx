import type { BoardId, ColumnId, TaskId, UserId } from "@audit/domain/ids"
import type { ProjectSummary } from "@audit/domain/projects/schema"
import type { BoardView, TaskCard } from "@audit/domain/tasks/schema"
import { Banner } from "@audit/kit/banner"
import { Board } from "@audit/kit/board"
import { Button, IconButton, LinkButton } from "@audit/kit/button"
import { EmptyState, ErrorState } from "@audit/kit/empty"
import { FilterBar, type ActiveFilters } from "@audit/kit/filter-bar"
import { Menu, type MenuEntry } from "@audit/kit/menu"
import { Dialog } from "@audit/kit/dialog"
import { Field, Input } from "@audit/kit/field"
import { SegmentedControl } from "@audit/kit/choice"
import { Breadcrumbs } from "@audit/kit/page"
import { cx, page } from "@audit/kit/recipes.ts"
import { SidePanel } from "@audit/kit/sheet"
import { entityActions } from "@audit/web-core/actions/entity"
import { announce } from "@audit/web-core/announce"
import { callApi } from "@audit/web-core/api"
import { readCollapsedColumns, writeCollapsedColumn } from "@audit/web-core/board/collapsed"
import { deleteTasksLater } from "@audit/web-core/board/delete-later"
import {
  cardStep,
  lanesOf,
  locate,
  moveInLanes,
  planMove,
  taskNumber,
} from "@audit/web-core/board/model"
import {
  createTaskMutation,
  loadMoreColumnMutation,
  moveManyMutation,
  moveTaskMutation,
} from "@audit/web-core/board/mutations"
import { registerBoardShortcuts } from "@audit/web-core/board/shortcuts"
import { modKey } from "@audit/web-core/platform"
import { registerShortcut } from "@audit/web-core/shortcuts/keys"
import { taskHref } from "@audit/web-core/entity-links"
import {
  boardViewQuery,
  keys,
  labelsQuery,
  membersQuery,
  projectsQuery,
  savedFiltersQuery,
  sessionQuery,
  taskDetailQuery,
} from "@audit/web-core/queries"
import { pinnedProjects, setPinned } from "@audit/web-core/sidebar"
import { tagTreeQuery } from "@audit/web-core/tags/queries"
import { priorityNames } from "@audit/web-core/tasks/labels"
import { countActiveFilters, PRIORITY_ORDER } from "@audit/web-core/tasks/search"
import { plural, t } from "@lingui/core/macro"
import { useMutation, useQuery, useQueryClient } from "@tanstack/solid-query"
import { useNavigate } from "@tanstack/solid-router"
import ArrowUpRight from "lucide-solid/icons/arrow-up-right"
import Columns3 from "lucide-solid/icons/columns-3"
import FolderKanban from "lucide-solid/icons/folder-kanban"
import Plus from "lucide-solid/icons/plus"
import Trash2 from "lucide-solid/icons/trash"
import X from "lucide-solid/icons/x"
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  on,
  onCleanup,
  onMount,
  Show,
  Suspense,
  type Accessor,
} from "solid-js"
import { actionEntries } from "../actions/entity-menu.tsx"
import { fromStore, useOnline } from "../lib/reactive.ts"
import { projectRights, ProjectSkeleton, useProject } from "../projects/project-context.tsx"
import { usePageTitle } from "../shell/page-title.ts"
import { usePaletteCommands } from "../shell/palette.tsx"
import { useTopBar } from "../shell/top-bar.tsx"
import { TaskDetailView } from "../tasks/task-detail.tsx"
import { TaskLoader, TaskSkeleton } from "../tasks/task-loader.tsx"
import { ColumnView } from "./board-column.tsx"
import {
  duePresetOf,
  dueRange,
  filtersOf,
  type BoardSearch,
  type DuePreset,
} from "./board-search.ts"
import { ColumnDialog, type ColumnEdit, type ColumnSave } from "./column-dialog.tsx"
import { createBoardDrag, type Over } from "./drag.ts"
import { NewTaskDialog } from "./new-task-dialog.tsx"
import { TaskCardView } from "./task-card.tsx"

export interface BoardPageProps {
  readonly search: Accessor<BoardSearch>
  /** Changes the address: filters, the open task, the new-task request. */
  readonly setSearch: (next: BoardSearch, options?: { replace?: boolean }) => void
}

/** The project's board, or why there is none. */
export const BoardPage = (props: BoardPageProps) => {
  const project = useProject()
  usePageTitle(() => t`${project().name} board`)
  return (
    <Show
      when={project().defaultBoardId}
      keyed
      fallback={
        <div class={page.frame}>
          <EmptyState
            page
            icon={Columns3}
            title={t`This project has no board`}
            description={t`Its tasks live on a board; ask a project manager to add one.`}
          />
        </div>
      }
    >
      {(boardId) => <BoardScreen {...props} project={project()} boardId={boardId} />}
    </Show>
  )
}

/** The task panel's width on this device. */
const PANEL_WIDTH_KEY = "audit.taskPanel.width"
const PANEL_WIDTH = 440

/** The address with `patch` merged; `undefined` removes a key. */
const patched = (search: BoardSearch, patch: Partial<Record<keyof BoardSearch, unknown>>) => {
  const next: Record<string, unknown> = { ...search }
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete next[key]
    else next[key] = value
  }
  return next as BoardSearch
}

const BoardScreen = (props: BoardPageProps & { project: ProjectSummary; boardId: BoardId }) => {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const online = useOnline()
  const session = useQuery(() => ({ ...sessionQuery, enabled: false }))
  const rights = () => projectRights(props.project)
  const editable = () => rights().write && online()
  const manageable = () => rights().manage && props.project.status === "active" && online()
  const update = (patch: Partial<Record<keyof BoardSearch, unknown>>, replace = false) =>
    props.setSearch(patched(props.search(), patch), { replace })

  // --- Data ------------------------------------------------------------------
  const filters = createMemo(() => filtersOf(props.search()), undefined, {
    equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  })
  const filtered = () => countActiveFilters(filters()) > 0
  const view = useQuery(() => ({
    ...boardViewQuery(props.boardId, filters()),
    // A change of filters keeps the board on screen until the matching cards are in.
    placeholderData: (previous: BoardView | undefined) => previous,
  }))
  // The board's size without filters, for "Showing N of M": one card per column is enough.
  const total = useQuery(() => ({
    queryKey: ["board", props.boardId, "view", "total"] as const,
    queryFn: () =>
      callApi((api) =>
        api.tasks.board({ params: { boardId: props.boardId }, query: { limit: 1 } }),
      ),
    enabled: filtered(),
  }))
  const members = useQuery(() => membersQuery)
  const labels = useQuery(() => labelsQuery(props.project.id))
  const savedViews = useQuery(() => savedFiltersQuery(props.project.id))
  const tags = useQuery(() => tagTreeQuery)
  const projects = useQuery(() => projectsQuery)
  const pinned = fromStore(pinnedProjects)

  const columns = () => view.data?.columns ?? []
  const lanes = createMemo(() => (view.data === undefined ? {} : lanesOf(view.data)))
  const tasks = createMemo(() => {
    const byId = new Map<string, TaskCard>()
    for (const column of columns()) for (const task of column.tasks) byId.set(task.id, task)
    return byId
  })
  const shown = () => columns().reduce((sum, column) => sum + column.taskCount, 0)
  const all = () =>
    filtered()
      ? (total.data?.columns.reduce((sum, column) => sum + column.taskCount, 0) ?? shown())
      : shown()
  const memberNames = createMemo(
    () =>
      new Map((members.data ?? []).map((member) => [member.userId as string, member.displayName])),
  )
  const labelNames = createMemo(
    () => new Map((labels.data ?? []).map((label) => [label.id as string, label.name])),
  )

  // --- Writes ----------------------------------------------------------------
  const move = useMutation(() => moveTaskMutation(queryClient, props.boardId))
  const moveMany = useMutation(() => moveManyMutation(queryClient, props.boardId))
  const create = useMutation(() => createTaskMutation(queryClient, props.boardId))
  const loadMore = useMutation(() => loadMoreColumnMutation(queryClient, props.boardId, filters()))
  const [loading, setLoading] = createSignal<ReadonlySet<string>>(new Set())

  // --- Selection, focus, collapse --------------------------------------------
  const [selected, setSelected] = createSignal<ReadonlySet<string>>(new Set())
  const [active, setActive] = createSignal<string>()
  const [collapsed, setCollapsed] = createSignal(readCollapsedColumns(props.boardId))
  const quickAdds = new Map<string, HTMLInputElement>()
  const reveals = new Map<string, (id: string) => void>()
  let board: HTMLElement | undefined
  /** The card `c` jumped from, so Escape in the quick add goes back to it. */
  let addedFrom: string | undefined

  // The tab stop is a card still on the board: the one last focused, else the first one.
  const tabStop = createMemo(() => {
    const current = active()
    if (current !== undefined && tasks().has(current)) return current
    for (const column of columns()) {
      if (collapsed().has(column.id)) continue
      const first = lanes()[column.id]?.[0]
      if (first !== undefined) return first
    }
    return undefined
  })
  // Selected cards that left the board leave the selection.
  createEffect(() => {
    const present = [...selected()].filter((id) => tasks().has(id))
    if (present.length !== selected().size) setSelected(new Set(present))
  })

  const focusCard = (
    id: string | undefined,
    target: "title" | "grip" = "title",
    column = id === undefined ? undefined : locate(lanes(), id),
  ) => {
    if (id === undefined) return
    setActive(id)
    if (column !== undefined) reveals.get(column)?.(id)
    let tries = 0
    const attempt = () => {
      const element =
        target === "title"
          ? document.getElementById(`board-card-${id}`)
          : document.querySelector<HTMLElement>(`[data-grip-for="${id}"]`)
      const inPlace = column === undefined || element?.closest(`[data-column-id="${column}"]`)
      if (element !== null && inPlace) element.focus()
      else if (tries++ < 20) requestAnimationFrame(attempt)
    }
    requestAnimationFrame(attempt)
  }

  /** The card last added to the selection, where a Shift+click run starts. */
  let anchor: string | undefined
  const toggleSelected = (id: string, on: boolean) => {
    const next = new Set(selected())
    if (on) next.add(id)
    else next.delete(id)
    if (on) anchor = id
    setSelected(next)
    announce(plural(next.size, { one: "# task selected", other: "# tasks selected" }))
  }

  /** Selects the cards between the anchor and `id` when they share a column, else just `id`. */
  const selectRun = (id: string) => {
    const column = locate(lanes(), id)
    const lane = column === undefined ? undefined : lanes()[column]
    const from = anchor === undefined ? -1 : (lane?.indexOf(anchor) ?? -1)
    const to = lane?.indexOf(id) ?? -1
    if (lane === undefined || from < 0 || to < 0) return toggleSelected(id, true)
    const next = new Set(selected())
    for (const card of lane.slice(Math.min(from, to), Math.max(from, to) + 1)) next.add(card)
    setSelected(next)
    announce(plural(next.size, { one: "# task selected", other: "# tasks selected" }))
  }

  const setColumnCollapsed = (columnId: string, value: boolean) => {
    setCollapsed(writeCollapsedColumn(props.boardId, columnId, value))
    // Focus stays on the toggle, which is redrawn in the column's other shape.
    const column = columns().find((candidate) => candidate.id === columnId)?.name ?? ""
    requestAnimationFrame(() => {
      const label = value ? t`Expand ${column}` : t`${column} options`
      document
        .querySelector<HTMLElement>(`[data-column-id="${columnId}"] button[aria-label="${label}"]`)
        ?.focus()
    })
  }

  // --- Drag ------------------------------------------------------------------
  const taskKey = (id: string) => tasks().get(id)?.key ?? ""
  const drag = createBoardDrag({
    lanes,
    collapsed,
    selected,
    columnName: (id) => columns().find((column) => column.id === id)?.name ?? "",
    taskKey,
    board: () => board,
    drop: (ids, over: Over, mode) => {
      const current = view.data
      if (current === undefined) return
      if (ids.length > 1) {
        moveMany.mutate({ taskIds: ids as Array<TaskId>, columnId: over.column as ColumnId })
        setSelected(new Set<string>())
        return
      }
      const id = ids[0] as string
      const from = lanes()
      const next = moveInLanes(from, id, over.column, over.before === id ? null : over.before)
      const unchanged =
        locate(from, id) === over.column &&
        (from[over.column] ?? []).join() === (next[over.column] ?? []).join()
      if (!unchanged) {
        const request = planMove(current, next, id, over.column)
        if (request !== undefined) move.mutate(request)
      }
      // The keyboard stays on the card it carried, now in its new column.
      if (mode === "keyboard") focusCard(id, "grip", over.column)
    },
  })

  // --- Search and filters ------------------------------------------------------
  const [text, setText] = createSignal(props.search().text ?? "")
  createEffect(
    on(
      () => props.search().text,
      (value) => setText(value ?? ""),
      { defer: true },
    ),
  )
  let typing: number | undefined
  const typeText = (value: string) => {
    setText(value)
    window.clearTimeout(typing)
    typing = window.setTimeout(
      () => update({ text: value.trim() === "" ? undefined : value.trim(), view: undefined }, true),
      250,
    )
  }
  onCleanup(() => window.clearTimeout(typing))
  // Each new count is said, so a screen reader hears what the filters left.
  createEffect(
    on(
      () => (view.isPlaceholderData ? undefined : shown()),
      (count) => {
        if (count !== undefined && filtered()) announce(t`Showing ${count} of ${all()} tasks`)
      },
      { defer: true },
    ),
  )

  const activeFilters = (): ActiveFilters => {
    const query = filters()
    const due = duePresetOf(query)
    return {
      assignee: query.assigneeId === undefined ? [] : [query.assigneeId],
      priority: query.priority === undefined ? [] : [query.priority],
      due: due === undefined ? [] : [due],
      tag: query.tag === undefined ? [] : [query.tag],
      label: query.labelId === undefined ? [] : [query.labelId],
    }
  }
  const setFilters = (next: ActiveFilters) => {
    const due = next["due"]?.[0] as DuePreset | undefined
    update({
      assigneeId: next["assignee"]?.[0],
      priority: next["priority"]?.[0],
      tag: next["tag"]?.[0],
      labelId: next["label"]?.[0],
      ...(due === undefined ? { dueAfter: undefined, dueBefore: undefined } : dueRange(due)),
      view: undefined,
    })
  }
  // Tags carried by tasks, nested ones included (`area/sub` filters `area/sub/…` too).
  const flatTags = createMemo(() =>
    (tags.data ?? []).filter((tag) => tag.tasks > 0).map((tag) => tag.path),
  )
  const me = () => session.data?.userId

  const [savingView, setSavingView] = createSignal(false)
  const saveView = async (name: string) => {
    const saved = await callApi((api) =>
      api.tasks.createSavedFilter({
        params: { projectId: props.project.id },
        payload: { name, filter: filters() },
      }),
    )
    await queryClient.invalidateQueries({ queryKey: keys.savedFilters(props.project.id) })
    update({ view: saved.id }, true)
  }

  // --- Menus -------------------------------------------------------------------
  const [menuTick, setMenuTick] = createSignal(0)
  const prefetchMenu = (id: string) =>
    void queryClient
      .prefetchQuery(taskDetailQuery(id as TaskId))
      .then(() => setMenuTick((tick) => tick + 1))
  const openTask = (key: string) => update({ task: Number(taskNumber(key)), comment: undefined })
  const taskMenu = (task: TaskCard): ReadonlyArray<MenuEntry> => {
    menuTick()
    return actionEntries(
      entityActions(
        {
          queryClient,
          navigate: (href) => {
            if (href === taskHref(task.projectKey, taskNumber(task.key))) openTask(task.key)
            else void navigate({ href })
          },
        },
        {
          kind: "task",
          task,
          columns: columns().map((column) => ({ id: column.id, name: column.name })),
        },
        {
          me: session.data ?? undefined,
          task: {
            detail: { data: queryClient.getQueryData(keys.task(task.id)), pending: false },
            members: { data: members.data, pending: members.isPending },
          },
        },
      ),
      (action) => editable() || ["open", "watch", "copy-link", "copy-key"].includes(action.id),
    )
  }
  const columnMenu = (
    column: BoardView["columns"][number],
    index: number,
  ): ReadonlyArray<MenuEntry> => [
    {
      label: t`Rename…`,
      onSelect: () => setColumnEdit({ kind: "rename", name: column.name, id: column.id }),
    },
    {
      label: t`Set a limit…`,
      onSelect: () =>
        setColumnEdit({ kind: "limit", name: column.name, limit: column.wipLimit, id: column.id }),
    },
    { type: "separator" },
    {
      label: t`Move left`,
      disabled: index === 0,
      onSelect: () => void moveColumn(column.id, index - 1),
    },
    {
      label: t`Move right`,
      disabled: index === columns().length - 1,
      onSelect: () => void moveColumn(column.id, index + 1),
    },
  ]

  const [columnEdit, setColumnEdit] = createSignal<(ColumnEdit & { id?: string }) | undefined>()
  const refreshBoard = () => queryClient.invalidateQueries({ queryKey: ["board", props.boardId] })
  const saveColumn = async (save: ColumnSave) => {
    const id = columnEdit()?.id as ColumnId | undefined
    if (save.kind === "new") {
      await callApi((api) =>
        api.boards.createColumn({
          params: { boardId: props.boardId },
          payload: { name: save.name, category: save.category },
        }),
      )
    } else if (id !== undefined) {
      await callApi((api) =>
        api.boards.updateColumn({
          params: { columnId: id },
          payload: save.kind === "rename" ? { name: save.name } : { wipLimit: save.limit },
        }),
      )
    }
    await refreshBoard()
  }
  const moveColumn = async (columnId: string, to: number) => {
    const others = columns().filter((column) => column.id !== columnId)
    const after = to === 0 ? null : (others[to - 1]?.id ?? null)
    try {
      await callApi((api) =>
        api.boards.moveColumn({
          params: { columnId: columnId as ColumnId },
          payload: { afterColumnId: after },
        }),
      )
      await refreshBoard()
      const name = columns().find((column) => column.id === columnId)?.name ?? ""
      announce(t`Moved the ${name} column`)
    } catch {
      announce(t`Could not move the column.`)
    }
  }

  // --- Keyboard ------------------------------------------------------------------
  const titleKey = (event: KeyboardEvent, id: string) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    const step = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"]
    if (step.includes(event.key)) {
      event.preventDefault()
      focusCard(cardStep(lanes(), collapsed(), id, event.key))
    } else if (event.key === "c" && editable()) {
      event.preventDefault()
      addedFrom = id
      const column = locate(lanes(), id)
      if (column !== undefined) quickAdds.get(column)?.focus()
    } else if (event.key === "x") {
      event.preventDefault()
      toggleSelected(id, !selected().has(id))
    } else if (event.key === "Escape" && selected().size > 0) {
      event.preventDefault()
      setSelected(new Set<string>())
    }
  }
  onMount(() => {
    const stop = registerBoardShortcuts({
      n: () => {
        if (editable()) update({ new: "task" })
      },
      Escape: () => setSelected(new Set<string>()),
    })
    onCleanup(stop)
  })

  // --- Shell -----------------------------------------------------------------------
  usePaletteCommands(() => [
    ...(editable()
      ? [
          {
            id: "create-task",
            label: t`Create task`,
            icon: Plus,
            shortcut: "N",
            keywords: [t`New task`],
            onSelect: () => update({ new: "task" }),
          },
        ]
      : []),
    ...(filtered()
      ? [
          {
            id: "clear-filters",
            label: t`Clear filters`,
            icon: X,
            onSelect: () => props.setSearch({}),
          },
        ]
      : []),
  ])
  useTopBar({
    crumbs: () => (
      <Breadcrumbs
        label={t`Breadcrumb`}
        type={{ label: t`Projects`, href: "/projects", icon: FolderKanban }}
        object={`${props.project.key} ${props.project.name}`}
        objectHref={`/p/${props.project.key}/board`}
        page={t`Board`}
        siblings={(projects.data ?? [])
          .filter((candidate) => !candidate.metadataOnly && candidate.status !== "deleted")
          .map((candidate) => ({
            id: candidate.id,
            label: `${candidate.key} ${candidate.name}`,
            href: `/p/${candidate.key}/board`,
          }))}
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
          onClick={() => update({ new: "task" })}
        />
      </Show>
    ),
    phone: { title: props.project.name, back: { label: t`Projects`, href: "/projects" } },
  })

  // --- Side panel ------------------------------------------------------------------
  // From 1280 px the board makes room for the panel instead of going under it.
  const wideScreen = window.matchMedia("(min-width: 80rem)")
  const [wide, setWide] = createSignal(wideScreen.matches)
  onMount(() => {
    const follow = () => setWide(wideScreen.matches)
    wideScreen.addEventListener("change", follow)
    onCleanup(() => wideScreen.removeEventListener("change", follow))
  })
  const [panelWidth, setPanelWidth] = createSignal(
    Number(localStorage.getItem(PANEL_WIDTH_KEY)) || PANEL_WIDTH,
  )
  const openKey = () => {
    const number = props.search().task
    return number === undefined ? undefined : `${props.project.key}-${number}`
  }
  const openId = () => {
    const key = openKey()
    return [...tasks().values()].find((task) => task.key === key)?.id
  }
  /** The room the board leaves for the panel: from 1280 px, while a task is open. */
  const panelRoom = () => (wide() && props.search().task !== undefined ? panelWidth() : 0)
  // The open card scrolls into view beside the panel, sideways too, also when the panel's width
  // changes. Two frames: the board takes its narrower width only once the panel is laid out.
  createEffect(
    on([openId, panelRoom], ([id, room]) => {
      // Below 1280 px the panel covers the board: there is nothing to make visible beside it.
      if (id === undefined || room === 0) return
      const column = locate(lanes(), id)
      if (column !== undefined) reveals.get(column)?.(id)
      requestAnimationFrame(() =>
        requestAnimationFrame(() =>
          document
            .getElementById(`board-card-${id}`)
            ?.scrollIntoView({ block: "nearest", inline: "nearest" }),
        ),
      )
    }),
  )
  // Up and down in the panel open the card above or below in its column.
  onMount(() => {
    const stop = registerShortcut({
      keys: ["ArrowUp", "ArrowDown"],
      blocked: (event) =>
        props.search().task === undefined ||
        event.defaultPrevented ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        !(event.target instanceof Element) ||
        event.target.closest(
          "input, textarea, select, [contenteditable], [role=listbox], [role=menu], [role=combobox]",
        ) !== null ||
        event.target.closest("[role=dialog]") === null,
      run: (event) => {
        const id = openId()
        if (id === undefined) return
        const next = cardStep(lanes(), collapsed(), id, event.key)
        const task = next === undefined ? undefined : tasks().get(next)
        if (task === undefined) return
        event.preventDefault()
        update({ task: Number(taskNumber(task.key)), comment: undefined }, true)
      },
    })
    onCleanup(stop)
  })

  // --- Render ------------------------------------------------------------------------
  return (
    <div
      class="flex min-h-0 flex-1 flex-col"
      style={{
        "padding-inline-end": panelRoom() === 0 ? undefined : `${panelRoom()}px`,
      }}
    >
      <h1 class="sr-only" tabIndex={-1} data-route-focus="">
        {t`${props.project.name} board`}
      </h1>
      <div class="flex flex-col gap-3 border-b border-line px-4 py-3 md:px-8 lg:px-10">
        <FilterBar
          search={text()}
          onSearchChange={typeText}
          searchLabel={t`Search this board`}
          filters={[
            {
              id: "assignee",
              label: t`Assignee`,
              single: true,
              options: [
                ...(me() === undefined ? [] : [{ value: me() as string, label: t`Me` }]),
                ...(members.data ?? [])
                  .filter((member) => member.userId !== me() && member.deactivatedAt === null)
                  .map((member) => ({ value: member.userId, label: member.displayName })),
              ],
            },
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
              ],
            },
            ...(flatTags().length === 0
              ? []
              : [
                  {
                    id: "tag",
                    label: t`Tag`,
                    single: true,
                    options: flatTags().map((path) => ({ value: path, label: `#${path}` })),
                  },
                ]),
            ...((labels.data ?? []).length === 0
              ? []
              : [
                  {
                    id: "label",
                    label: t`Label`,
                    single: true,
                    options: (labels.data ?? []).map((label) => ({
                      value: label.id,
                      label: label.name,
                    })),
                  },
                ]),
          ]}
          active={activeFilters()}
          onActiveChange={setFilters}
          searchWidth="fixed"
          after={
            <>
              <span class="text-xs whitespace-nowrap text-fg-subtle tabular-nums">
                {filtered()
                  ? t`Showing ${shown()} of ${all()}`
                  : plural(all(), { one: "# task", other: "# tasks" })}
              </span>
              <Show when={(savedViews.data ?? []).length > 0}>
                <SegmentedControl
                  label={t`Saved views`}
                  value={props.search().view ?? ""}
                  onChange={(value) => {
                    const saved = savedViews.data?.find((candidate) => candidate.id === value)
                    props.setSearch(saved === undefined ? {} : { ...saved.filter, view: saved.id })
                  }}
                  options={[
                    { value: "", label: t`All tasks` },
                    ...(savedViews.data ?? []).map((saved) => ({
                      value: saved.id,
                      label: saved.name,
                    })),
                  ]}
                />
              </Show>
            </>
          }
          end={
            <>
              <Show when={filtered() && props.search().view === undefined}>
                <Button size="sm" variant="ghost" onClick={() => setSavingView(true)}>
                  {t`Save view`}
                </Button>
              </Show>
              <Show when={editable()}>
                <Button
                  variant="primary"
                  icon={Plus}
                  class="max-md:hidden"
                  onClick={() => update({ new: "task" })}
                >
                  {t`New task`}
                </Button>
              </Show>
            </>
          }
        />
      </div>
      <Show when={props.project.status === "archived"}>
        <div class="px-4 pt-3 md:px-8 lg:px-10">
          <Banner tone="info" title={t`This project is archived`}>
            {t`Its board can be read but not changed.`}
          </Banner>
        </div>
      </Show>
      <Show when={props.project.status === "active" && !rights().write}>
        <div class="px-4 pt-3 md:px-8 lg:px-10">
          <Banner tone="info">
            {t`You can view this board. Ask a project manager if you need to change it.`}
          </Banner>
        </div>
      </Show>
      <Show
        when={!(view.isError && view.data === undefined)}
        fallback={
          <div class={page.frame}>
            <ErrorState
              title={t`The board could not load`}
              description={t`Check your connection and try again.`}
              onRetry={() => void view.refetch()}
            />
          </div>
        }
      >
        <Show when={view.data !== undefined} fallback={<ProjectSkeleton />}>
          <Show when={filtered() && shown() === 0 && !view.isPlaceholderData}>
            <p class="px-4 pt-3 text-base text-fg-subtle md:px-8 lg:px-10" role="status">
              {t`No tasks match these filters.`}{" "}
              <button
                type="button"
                class="rounded-sm font-medium text-link hover:underline"
                onClick={() => props.setSearch({})}
              >
                {t`Clear filters`}
              </button>
            </p>
          </Show>
          <Board
            ref={(element) => (board = element)}
            label={t`Tasks by column`}
            class={cx(
              "min-h-0 flex-1 px-4 py-4 md:px-8 lg:px-10",
              view.isPlaceholderData && "opacity-60",
            )}
          >
            {/* Keyed by id: a column keeps its element (and the focus in it) when the board changes. */}
            <For each={columns().map((column) => column.id)}>
              {(columnId, index) => {
                const column = () =>
                  columns().find(
                    (candidate) => candidate.id === columnId,
                  ) as BoardView["columns"][number]
                return (
                  <ColumnView
                    column={column()}
                    ids={lanes()[column().id] ?? []}
                    collapsed={collapsed().has(column().id)}
                    onCollapsedChange={(value) => setColumnCollapsed(column().id, value)}
                    entries={[
                      ...(manageable()
                        ? [...columnMenu(column(), index()), { type: "separator" as const }]
                        : []),
                      {
                        label: t`Collapse`,
                        onSelect: () => setColumnCollapsed(columnId, true),
                      },
                    ]}
                    editable={editable()}
                    drag={drag}
                    exposeReveal={(reveal) => reveals.set(column().id, reveal)}
                    quickAddRef={(element) => quickAdds.set(column().id, element)}
                    onQuickAddEscape={() => {
                      const from = addedFrom
                      addedFrom = undefined
                      if (from !== undefined) focusCard(from)
                    }}
                    onQuickAdd={(title) =>
                      create.mutateAsync({ title, columnId: column().id as ColumnId })
                    }
                    loadingMore={loading().has(column().id)}
                    onLoadMore={() => {
                      const cursor = column().nextCursor
                      if (cursor === null || loading().has(column().id)) return
                      setLoading(new Set([...loading(), column().id]))
                      loadMore.mutate(
                        { columnId: column().id, cursor },
                        {
                          onSettled: () =>
                            setLoading(new Set([...loading()].filter((id) => id !== column().id))),
                        },
                      )
                    }}
                    card={(id) => {
                      const task = () => tasks().get(id)
                      return (
                        <Show when={task()}>
                          {(card) => (
                            <TaskCardView
                              task={card()}
                              people={(ids) =>
                                ids.map((user) => ({ name: memberNames().get(user) ?? "?" }))
                              }
                              labelNames={(ids) =>
                                ids.flatMap((label) => labelNames().get(label) ?? [])
                              }
                              active={tabStop() === id}
                              selected={selected().has(id)}
                              selecting={selected().size > 0}
                              open={props.search().task === Number(taskNumber(card().key))}
                              carried={drag.state()?.ids.includes(id) === true}
                              editable={editable()}
                              menu={() => [
                                {
                                  label: selected().has(id) ? t`Deselect` : t`Select`,
                                  onSelect: () => toggleSelected(id, !selected().has(id)),
                                },
                                { type: "separator" as const },
                                ...taskMenu(card()),
                              ]}
                              onMenuOpen={() => prefetchMenu(id)}
                              onOpen={(event) => {
                                if (drag.consumedClick()) return
                                // Ctrl/⌘+click adds a card to the selection, Shift+click the run
                                // from the last one picked; a plain click opens the task.
                                if (event.ctrlKey || event.metaKey)
                                  toggleSelected(id, !selected().has(id))
                                else if (event.shiftKey) selectRun(id)
                                else openTask(card().key)
                              }}
                              onFocus={() => setActive(id)}
                              onTitleKey={(event) => titleKey(event, id)}
                              onSelectedChange={(on) => toggleSelected(id, on)}
                              onPress={(event, item) => drag.press(event, id, item, false)}
                              onGripKey={(event) => {
                                if (drag.gripKey(event, id)) {
                                  event.preventDefault()
                                  event.stopPropagation()
                                }
                              }}
                              onGripBlur={() => drag.blur()}
                            />
                          )}
                        </Show>
                      )
                    }}
                  />
                )
              }}
            </For>
            <Show when={manageable()}>
              <button
                type="button"
                class="flex h-10 w-72 shrink-0 items-center gap-2 rounded-lg border border-dashed border-line px-3 text-sm font-medium text-fg-subtle hover:bg-tint hover:text-fg pointer-coarse:min-h-11"
                onClick={() => setColumnEdit({ kind: "new" })}
              >
                <Plus size={16} aria-hidden="true" />
                {t`Add column`}
              </button>
            </Show>
          </Board>
        </Show>
      </Show>
      <BulkBar
        count={selected().size}
        columns={columns()}
        editable={editable()}
        onMove={(columnId) => {
          moveMany.mutate({
            taskIds: [...selected()] as Array<TaskId>,
            columnId: columnId as ColumnId,
          })
          setSelected(new Set<string>())
        }}
        onAssign={(userId) => {
          const ids = [...selected()] as Array<TaskId>
          void callApi((api) =>
            api.tasks.bulkAssign({
              payload: { taskIds: ids, add: [userId as UserId], remove: [] },
            }),
          ).then(refreshBoard)
        }}
        members={(members.data ?? []).map((member) => ({
          value: member.userId,
          label: member.displayName,
        }))}
        onDelete={() => {
          const ids = [...selected()] as Array<TaskId>
          const first = tasks().get(ids[0] ?? "")
          deleteTasksLater(queryClient, props.boardId, ids, first?.key ?? "")
          setSelected(new Set<string>())
        }}
        onClear={() => setSelected(new Set<string>())}
      />
      <SidePanel
        open={props.search().task !== undefined}
        onOpenChange={(open) => {
          if (!open) update({ task: undefined, comment: undefined })
        }}
        // A comment link focuses that comment once it is drawn, not the panel's first control.
        focusOnOpen={props.search().comment === undefined}
        width={panelWidth()}
        onWidthChange={(width) => {
          setPanelWidth(width)
          localStorage.setItem(PANEL_WIDTH_KEY, String(width))
        }}
        title={`${props.project.key}-${props.search().task ?? ""}`}
        actions={
          <LinkButton
            variant="ghost"
            size="sm"
            icon={ArrowUpRight}
            href={taskHref(props.project.key, props.search().task ?? 0)}
          >
            {t`Open as page`}
          </LinkButton>
        }
      >
        {/* Solid Query suspends while a task first loads: the boundary is here, so the board
            stays on screen behind the panel. */}
        <Suspense fallback={<TaskSkeleton />}>
          <Show when={props.search().task} keyed>
            {(number) => (
              <TaskLoader project={props.project} number={number}>
                {(task) => (
                  <TaskDetailView
                    task={task()}
                    projectWritable={rights().write}
                    members={members.data ?? []}
                    labels={labels.data ?? []}
                    columns={columns()}
                    comment={props.search().comment}
                  />
                )}
              </TaskLoader>
            )}
          </Show>
        </Suspense>
      </SidePanel>
      <NewTaskDialog
        open={props.search().new === "task" && editable()}
        onOpenChange={(open) => {
          if (!open) update({ new: undefined }, true)
        }}
        boardId={props.boardId}
        columns={columns()}
        members={members.data ?? []}
      />
      <ColumnDialog
        edit={columnEdit()}
        onClose={() => setColumnEdit(undefined)}
        onSave={saveColumn}
      />
      <SaveViewDialog open={savingView()} onOpenChange={setSavingView} onSave={saveView} />
    </div>
  )
}

/** Names the filters shown now as a saved view of the project. */
const SaveViewDialog = (props: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSave: (name: string) => Promise<unknown>
}) => {
  const formId = createUniqueId()
  const [name, setName] = createSignal("")
  const [pending, setPending] = createSignal(false)
  const [error, setError] = createSignal<string>()
  const submit = async (event: SubmitEvent) => {
    event.preventDefault()
    const value = name().trim()
    if (value === "") {
      setError(t`Give the view a name.`)
      return
    }
    setPending(true)
    try {
      await props.onSave(value)
      setName("")
      props.onOpenChange(false)
    } catch {
      setError(t`Could not save the view. Try again.`)
    } finally {
      setPending(false)
    }
  }
  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        setError(undefined)
        props.onOpenChange(open)
      }}
      title={t`Save view`}
      description={t`Everyone on the project can switch to it from the board.`}
      footer={
        <>
          <Button onClick={() => props.onOpenChange(false)}>{t`Cancel`}</Button>
          <Button type="submit" form={formId} variant="primary" loading={pending()}>
            {t`Save view`}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={(event) => void submit(event)}>
        <Field label={t`Name`} error={error()}>
          <Input
            value={name()}
            maxLength={80}
            autocomplete="off"
            onInput={(event) => setName(event.currentTarget.value)}
          />
        </Field>
      </form>
    </Dialog>
  )
}

/** What can be done to the selected cards at once: move, assign, delete (with Undo). */
const BulkBar = (props: {
  count: number
  columns: BoardView["columns"]
  members: ReadonlyArray<{ value: string; label: string }>
  editable: boolean
  onMove: (columnId: string) => void
  onAssign: (userId: string) => void
  onDelete: () => void
  onClear: () => void
}) => (
  <Show when={props.count > 0}>
    <div
      role="toolbar"
      aria-label={t`Selected tasks`}
      class="fixed inset-x-4 bottom-20 z-40 mx-auto flex max-w-max items-center gap-1 rounded-xl bg-surface p-1.5 ps-3.5 shadow-lg ring-1 ring-line toast-motion md:bottom-6"
    >
      <span class="flex flex-col pe-2">
        <span class="text-base font-medium whitespace-nowrap text-fg-strong tabular-nums">
          {plural(props.count, { one: "# selected", other: "# selected" })}
        </span>
        {/* How to add more: the board shows no boxes until a selection starts. */}
        <span class="text-xs text-fg-subtle max-md:hidden">
          {t`${modKey()}+click or X adds a card, Shift+click a run`}
        </span>
      </span>
      <Show when={props.editable}>
        <Menu
          placement="top-start"
          entries={props.columns.map((column) => ({
            label: column.name,
            onSelect: () => props.onMove(column.id),
          }))}
          trigger={(trigger) => (
            <Button {...trigger} size="sm" variant="ghost">
              {t`Move to`}
            </Button>
          )}
        />
        <Menu
          placement="top-start"
          entries={props.members.map((member) => ({
            label: member.label,
            onSelect: () => props.onAssign(member.value),
          }))}
          trigger={(trigger) => (
            <Button {...trigger} size="sm" variant="ghost">
              {t`Assign`}
            </Button>
          )}
        />
        <Button
          size="sm"
          variant="ghost"
          icon={Trash2}
          class="text-danger"
          onClick={props.onDelete}
        >
          {t`Delete`}
        </Button>
      </Show>
      <IconButton label={t`Clear the selection`} icon={X} size="sm" onClick={props.onClear} />
    </div>
  </Show>
)
