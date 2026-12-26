import type { BoardId, ColumnId, TaskId, UserId } from "@audit/domain/ids"
import type { ProjectSummary } from "@audit/domain/projects/schema"
import type { BoardView, TaskCard } from "@audit/domain/tasks/schema"
import { Banner } from "@audit/kit/banner"
import { Board } from "@audit/kit/board"
import { Button, IconButton, LinkButton } from "@audit/kit/button"
import { EmptyState, ErrorState } from "@audit/kit/empty"
import { FilterBar, type ActiveFilters } from "@audit/kit/filter-bar"
import { Menu, type MenuEntry } from "@audit/kit/menu"
import { ConfirmDialog, Dialog } from "@audit/kit/dialog"
import { Field, Input } from "@audit/kit/field"
import { SegmentedControl } from "@audit/kit/choice"
import { createMedia, PHONE } from "@audit/kit/media.ts"
import { Breadcrumbs, PageHeader } from "@audit/kit/page"
import { cx, page } from "@audit/kit/recipes.ts"
import { SidePanel } from "@audit/kit/sheet"
import { entityActions } from "@audit/web-core/actions/entity"
import { announce } from "@audit/web-core/announce"
import { callApi } from "@audit/web-core/api"
import { readCollapsedColumns, writeCollapsedColumn } from "@audit/web-core/board/collapsed"
import { deleteTasksLater } from "@audit/web-core/board/delete-later"
import { errorKind } from "@audit/web-core/errors"
import {
  cardStep,
  lanesOf,
  locate,
  moveInLanes,
  planMove,
  taskNumber,
} from "@audit/web-core/board/model"
import {
  bulkActionMutation,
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
import { toast } from "@audit/web-core/toast"
import { plural, t } from "@lingui/core/macro"
import { useMutation, useQuery, useQueryClient } from "@tanstack/solid-query"
import { useNavigate } from "@tanstack/solid-router"
import ArrowDown from "lucide-solid/icons/arrow-down"
import ArrowDownToLine from "lucide-solid/icons/arrow-down-to-line"
import ArrowUp from "lucide-solid/icons/arrow-up"
import ArrowUpDown from "lucide-solid/icons/arrow-up-down"
import ArrowUpRight from "lucide-solid/icons/arrow-up-right"
import ArrowUpToLine from "lucide-solid/icons/arrow-up-to-line"
import CircleAlert from "lucide-solid/icons/circle-exclamation-point"
import Columns3 from "lucide-solid/icons/columns-3"
import FolderKanban from "lucide-solid/icons/folder-kanban"
import Ellipsis from "lucide-solid/icons/ellipsis"
import Pencil from "lucide-solid/icons/pencil"
import Plus from "lucide-solid/icons/plus"
import SquareCheck from "lucide-solid/icons/square-check"
import SquareX from "lucide-solid/icons/square-x"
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
import { useSidebarRail } from "../shell/sidebar-rail.ts"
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
import { boardColumnsQuery } from "./columns-query.ts"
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
  // With a task open, the tab names it, so two tabs of one board can be told apart.
  const [openTitle, setOpenTitle] = createSignal<string>()
  usePageTitle(() => openTitle() ?? t`${project().name} board`)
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
      {(boardId) => (
        // Solid Query suspends while the board first loads: its outline shows meanwhile.
        <Suspense fallback={<ProjectSkeleton />}>
          <BoardScreen {...props} project={project()} boardId={boardId} onTitle={setOpenTitle} />
        </Suspense>
      )}
    </Show>
  )
}

/** The task panel's width on this device. */
const PANEL_WIDTH_KEY = "audit.taskPanel.width"
const PANEL_WIDTH = 440

/** How the board scrolls when it moves by itself: at once when motion is reduced. */
const motion = (): ScrollBehavior =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth"

/** The address with `patch` merged; `undefined` removes a key. */
const patched = (search: BoardSearch, patch: Partial<Record<keyof BoardSearch, unknown>>) => {
  const next: Record<string, unknown> = { ...search }
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete next[key]
    else next[key] = value
  }
  return next as BoardSearch
}

const BoardScreen = (
  props: BoardPageProps & {
    project: ProjectSummary
    boardId: BoardId
    /** Names the open task for the tab, `undefined` when none is. */
    onTitle: (title: string | undefined) => void
  },
) => {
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
  const total = useQuery(() => ({ ...boardColumnsQuery(props.boardId), enabled: filtered() }))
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
      ? // Not `total.data` until it is in: reading it earlier would suspend the whole board.
        ((total.isSuccess
          ? total.data.columns.reduce((sum, column) => sum + column.taskCount, 0)
          : undefined) ?? shown())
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
  const bulk = useMutation(() => bulkActionMutation(queryClient, props.boardId))
  // One observer serves every column, and TanStack calls the callbacks given to `mutate` only for
  // the last call: each write below waits on its own promise instead, so a column whose page was
  // overtaken by another column's still finishes loading.
  const loadMore = useMutation(() => loadMoreColumnMutation(queryClient, props.boardId, filters()))
  const [loading, setLoading] = createSignal<ReadonlySet<string>>(new Set())
  /** The page each column is loading, so a second ask waits for it instead of asking again. */
  const pages = new Map<string, Promise<void>>()
  /** Loads a column's next page; resolves once it is in, or once it failed (the toast says so). */
  const loadNext = (columnId: string): Promise<void> => {
    const pending = pages.get(columnId)
    if (pending !== undefined) return pending
    const cursor = columns().find((column) => column.id === columnId)?.nextCursor
    if (cursor === null || cursor === undefined) return Promise.resolve()
    setLoading(new Set([...loading(), columnId]))
    const page = loadMore
      .mutateAsync({ columnId: columnId as ColumnId, cursor })
      .then(
        () => undefined,
        () => undefined,
      )
      .finally(() => {
        pages.delete(columnId)
        setLoading(new Set([...loading()].filter((id) => id !== columnId)))
      })
    pages.set(columnId, page)
    return page
  }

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
    columnSize: (id) => columns().find((column) => column.id === id)?.taskCount ?? 0,
    taskKey,
    board: () => board,
    drop: (ids, over: Over, mode) => {
      if (ids.length > 1) {
        moveMany.mutate({ taskIds: ids as Array<TaskId>, columnId: over.column as ColumnId })
        setSelected(new Set<string>())
        return
      }
      const id = ids[0] as string
      place(id, over.column, over.before === id ? null : over.before)
      // The keyboard stays on the card it carried, now in its new column.
      if (mode === "keyboard") focusCard(id, "grip", over.column)
    },
  })

  /**
   * Moves one card before `before` in `column` (`null`: after its last loaded card); `false` when
   * it stays. `last` puts it after every card of the column, loaded or not.
   */
  const place = (id: string, column: string, before: string | null, last = false) => {
    const current = view.data
    if (current === undefined) return false
    const from = lanes()
    const next = moveInLanes(from, id, column, before)
    const unloaded = columns().find((candidate) => candidate.id === column)?.nextCursor !== null
    if (
      !(last && unloaded) &&
      locate(from, id) === column &&
      (from[column] ?? []).join() === (next[column] ?? []).join()
    )
      return false
    const planned = planMove(current, next, id, column)
    if (planned === undefined) return false
    // Past what is loaded, the card it would follow is not known here: the server finds the end.
    const request = last && unloaded ? { ...planned, afterTaskId: undefined } : planned
    moving.add(id)
    void move
      .mutateAsync(request)
      .catch(() => undefined)
      .finally(() => moving.delete(id))
    return true
  }

  /** Up, down, to the top or the bottom of its column: the menu's way to reorder (no drag). */
  const reorder = async (id: string, to: "up" | "down" | "top" | "bottom") => {
    const column = locate(lanes(), id)
    if (column === undefined) return
    // The card below the last loaded one is on the next page: it loads first.
    const end = () => (lanes()[column] ?? []).at(-1) === id
    if (to === "down" && end()) await loadNext(column)
    const lane = lanes()[column] ?? []
    const index = lane.indexOf(id)
    if (index < 0 || (to === "down" && index === lane.length - 1)) return
    const before =
      to === "top"
        ? (lane[0] ?? null)
        : to === "up"
          ? (lane[index - 1] ?? null)
          : to === "down"
            ? (lane[index + 2] ?? null)
            : null
    if (!place(id, column, before, to === "bottom")) return
    const total = columns().find((candidate) => candidate.id === column)?.taskCount ?? lane.length
    const position = to === "top" ? 1 : to === "up" ? index : to === "down" ? index + 2 : total
    announce(t`${taskKey(id)} is now at position ${position} of ${total}.`)
  }

  /** A submenu that reorders a card within its column, each entry off where it cannot move. */
  const reorderMenu = (id: string): MenuEntry => {
    const column = locate(lanes(), id)
    const lane = column === undefined ? [] : (lanes()[column] ?? [])
    const index = lane.indexOf(id)
    // Last only when nothing of the column is left to load.
    const end =
      index === lane.length - 1 &&
      columns().find((candidate) => candidate.id === column)?.nextCursor === null
    return {
      type: "submenu",
      label: t`Position`,
      icon: ArrowUpDown,
      entries: [
        {
          label: t`Move to top`,
          icon: ArrowUpToLine,
          disabled: index <= 0,
          onSelect: () => void reorder(id, "top"),
        },
        {
          label: t`Move up`,
          icon: ArrowUp,
          disabled: index <= 0,
          onSelect: () => void reorder(id, "up"),
        },
        {
          label: t`Move down`,
          icon: ArrowDown,
          disabled: end,
          onSelect: () => void reorder(id, "down"),
        },
        {
          label: t`Move to bottom`,
          icon: ArrowDownToLine,
          disabled: end,
          onSelect: () => void reorder(id, "bottom"),
        },
      ],
    }
  }

  // --- Focus on a card that moves ------------------------------------------------------
  // A card moves away under the keyboard (someone else moved it, or the menu did): focus goes to
  // the card now at its place in the column, else the board's tab stop, and the move is said.
  /** Cards this page moved itself; their move already says where they went. */
  const moving = new Set<string>()
  /** The card holding focus, where it was. */
  let focused: { id: string; column: string; index: number } | undefined
  const notePlace = (id: string) => {
    const column = locate(lanes(), id)
    focused =
      column === undefined ? undefined : { id, column, index: (lanes()[column] ?? []).indexOf(id) }
  }
  const onBoardFocusIn = (event: FocusEvent) => {
    const card =
      event.target instanceof Element ? event.target.closest<HTMLElement>("[data-task-id]") : null
    const id = card?.dataset["taskId"]
    if (id === undefined) focused = undefined
    else notePlace(id)
  }
  const onBoardFocusOut = (event: FocusEvent) => {
    const card =
      event.target instanceof Element ? event.target.closest<HTMLElement>("[data-task-id]") : null
    if (card === null) return
    const to = event.relatedTarget
    // Into another card: its focusin notes it. Into the card's menu: focus comes back to the card.
    // Anywhere else: the person moved on.
    if (to instanceof Element && to.closest("[data-task-id], [role='menu']") !== null) return
    if (to !== null) {
      focused = undefined
      return
    }
    // Focus left for nothing: the person clicked away, unless the card's element just went.
    queueMicrotask(() => {
      if (card.isConnected) focused = undefined
    })
  }
  createEffect(
    on(
      lanes,
      (now) => {
        const was = focused
        if (was === undefined) return
        const column = locate(now, was.id)
        if (column === was.column || moving.has(was.id)) return notePlace(was.id)
        const active = document.activeElement
        if (active !== null && active !== document.body) return
        const lane = now[was.column] ?? []
        const next = lane[Math.min(was.index, lane.length - 1)] ?? tabStop()
        const key = taskKey(was.id) || cardKeys.get(was.id) || ""
        const name = columns().find((candidate) => candidate.id === column)?.name
        announce(name === undefined ? t`${key} left the board.` : t`${key} moved to ${name}.`)
        focused = undefined
        if (next !== undefined) focusCard(next)
      },
      { defer: true },
    ),
  )
  /** Keys of the cards last on the board, for a card that has just left it. */
  const cardKeys = new Map<string, string>()
  createEffect(() => {
    for (const [id, task] of tasks()) cardKeys.set(id, task.key)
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
  /** The saved view in use, to rename or delete. */
  const currentView = () =>
    savedViews.data?.find((candidate) => candidate.id === props.search().view)
  const [viewEdit, setViewEdit] = createSignal<"rename" | "delete">()
  const renameView = async (name: string) => {
    const old = currentView()
    if (old === undefined) return
    await callApi((api) =>
      api.tasks.renameSavedFilter({ params: { filterId: old.id }, payload: { name } }),
    )
    await queryClient.invalidateQueries({ queryKey: keys.savedFilters(props.project.id) })
    announce(t`Renamed the view to ${name}.`)
  }
  const deleteView = async () => {
    const old = currentView()
    if (old === undefined) return
    try {
      await callApi((api) => api.tasks.deleteSavedFilter({ params: { filterId: old.id } }))
    } catch {
      toast({ tone: "error", title: t`Could not delete the view.` })
      return
    }
    await queryClient.invalidateQueries({ queryKey: keys.savedFilters(props.project.id) })
    props.setSearch({})
    announce(t`Deleted the view ${old.name}.`)
  }

  // --- Menus -------------------------------------------------------------------
  const [menuTick, setMenuTick] = createSignal(0)
  const prefetchMenu = (id: string) =>
    void queryClient
      .prefetchQuery(taskDetailQuery(id as TaskId))
      .then(() => setMenuTick((tick) => tick + 1))
  const openTask = (key: string) => update({ task: Number(taskNumber(key)), comment: undefined })

  /**
   * A task just added comes into view: its column scrolls to it, the board to the column. When
   * the board does not show it (filtered out, or past what is loaded), a notice offers to open it.
   */
  const showAdded = (task: Pick<TaskCard, "id" | "key" | "title">) => {
    const column = locate(lanes(), task.id)
    if (column === undefined) {
      toast({
        title: t`Added ${task.key}`,
        description: task.title,
        action: { label: t`Open`, onClick: () => openTask(task.key) },
      })
      return
    }
    reveals.get(column)?.(task.id)
    board
      ?.querySelector(`[data-column-id="${column}"]`)
      ?.scrollIntoView({ inline: "nearest", block: "nearest", behavior: motion() })
  }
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
      toast({ tone: "error", title: t`Could not move the column.` })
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
  const phone = createMedia(PHONE)
  const wide = createMedia("(min-width: 80rem)")
  const [panelWidth, setPanelWidth] = createSignal(
    Number(localStorage.getItem(PANEL_WIDTH_KEY)) || PANEL_WIDTH,
  )
  // The task the panel shows: the last one opened, kept while the panel slides out, so it does
  // not empty itself on the way.
  const [panelTask, setPanelTask] = createSignal(props.search().task)
  createEffect(() => {
    const number = props.search().task
    if (number !== undefined) setPanelTask(number)
  })
  const shownKey = () => `${props.project.key}-${panelTask() ?? ""}`
  const openId = () => {
    if (props.search().task === undefined) return undefined
    const key = shownKey()
    return [...tasks().values()].find((task) => task.key === key)?.id
  }
  /** The title of the task the panel loaded, for a task the board does not show (filtered out). */
  const [loadedTitle, setLoadedTitle] = createSignal("")
  const shownTitle = () => {
    const key = shownKey()
    return [...tasks().values()].find((task) => task.key === key)?.title ?? loadedTitle()
  }
  createEffect(() =>
    props.onTitle(
      props.search().task === undefined || shownTitle() === ""
        ? undefined
        : `${shownKey()} ${shownTitle()}`,
    ),
  )

  /** Where the board was before it moved for the open card, and where it moved to. */
  let scrolled: { from: number; to: number } | undefined
  const restoreScroll = () => {
    const moved = scrolled
    scrolled = undefined
    // Only when the board is still where it was moved to: a board scrolled by hand stays.
    if (board === undefined || moved === undefined) return
    const reachable = Math.min(moved.to, board.scrollWidth - board.clientWidth)
    if (Math.abs(board.scrollLeft - reachable) > 1) return
    // After the board took its full width back, so the way back is not cut short.
    const area = board
    requestAnimationFrame(() => area.scrollTo({ left: moved.from, behavior: motion() }))
  }
  /** The panel's element, found from its title once it is drawn. */
  let panelTitle: HTMLElement | undefined
  /**
   * Whether the panel finished sliding in. Until then it covers the board, which keeps its full
   * width: making room at once would leave an empty strip where the panel has not arrived yet.
   */
  const [settled, setSettled] = createSignal(false)
  /** The card of the task the panel shows, wherever it now is on the board. */
  let shownId: string | undefined
  createEffect(() => {
    const id = openId()
    if (id !== undefined) shownId = id
  })
  /**
   * Once the panel has left: focus is on the card it was opened from, else (that card was drawn
   * anew, in the column a new status put it) on the task's card; then the board goes back to
   * where it was. Not sooner: the panel gives focus back only after it slid out, and a focus
   * that scrolls the card into view would undo the way back.
   */
  const afterClose = (panel: HTMLElement | null | undefined) => {
    const id = shownId
    shownId = undefined
    const leaving = panel?.getAnimations() ?? []
    void Promise.allSettled(leaving.map((animation) => animation.finished)).then(() =>
      // The panel hands focus back in a task of its own after it is gone: after that one.
      window.setTimeout(() =>
        requestAnimationFrame(() => {
          if (props.search().task !== undefined) return
          const focus = document.activeElement
          if (id !== undefined && (focus === null || focus === document.body)) focusCard(id)
        }),
      ),
    )
  }
  // Below 1280 px the panel covers the board: the sidebar gives up its width meanwhile.
  useSidebarRail(() => props.search().task !== undefined)
  createEffect(
    on(
      () => props.search().task !== undefined,
      (open) => {
        if (!open) {
          // The focus the panel gives back does not scroll, so the board goes back at once.
          restoreScroll()
          setSettled(false)
          afterClose(panelTitle?.closest<HTMLElement>("[role='dialog']"))
          return
        }
        requestAnimationFrame(() => {
          const panel = panelTitle?.closest<HTMLElement>("[role='dialog']")
          const moving = panel?.getAnimations() ?? []
          void Promise.allSettled(moving.map((animation) => animation.finished)).then(() => {
            if (props.search().task !== undefined) setSettled(true)
          })
        })
      },
    ),
  )
  /** The room the board leaves for the panel: from 1280 px, once the panel is in. */
  const panelRoom = () =>
    wide() && props.search().task !== undefined && settled() ? panelWidth() : 0

  /**
   * Brings the open card's column fully into view beside the panel, when it is not: the board
   * moves by whole columns, so the first one shown starts at the board's edge, never cut mid-word.
   */
  const showBeside = (columnId: string) => {
    if (board === undefined) return
    const column = board.querySelector<HTMLElement>(`[data-column-id="${columnId}"]`)
    if (column === null) return
    const style = getComputedStyle(board)
    const area = board.getBoundingClientRect()
    const left = area.left + Number.parseFloat(style.paddingInlineStart)
    const right = area.right - Number.parseFloat(style.paddingInlineEnd)
    const box = column.getBoundingClientRect()
    if (box.left >= left - 1 && box.right <= right + 1) return
    const current = board.scrollLeft
    const own = current + box.left - left
    let target = own
    if (box.right > right) {
      const needed = current + box.right - right
      // The first column start far enough along that the card's column ends inside the view.
      for (const other of board.querySelectorAll<HTMLElement>("[data-column-id]")) {
        const start = current + other.getBoundingClientRect().left - left
        if (start >= needed - 1 && start <= own) {
          target = start
          break
        }
      }
    }
    scrolled = { from: scrolled?.from ?? current, to: target }
    board.scrollTo({ left: target, behavior: motion() })
  }
  // The open card comes into view beside the panel, also when the panel's width changes. The
  // board moves only when the card would be hidden.
  createEffect(
    on([openId, panelRoom], ([id, room]) => {
      // Below 1280 px the panel covers the board: there is nothing to make visible beside it.
      if (id === undefined || room === 0) return
      const column = locate(lanes(), id)
      if (column === undefined) return
      reveals.get(column)?.(id)
      requestAnimationFrame(() => showBeside(column))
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
      onFocusIn={onBoardFocusIn}
      onFocusOut={onBoardFocusOut}
      style={{
        "padding-inline-end": panelRoom() === 0 ? undefined : `${panelRoom()}px`,
      }}
    >
      {/* Below 1280 px the open panel covers the board's end: the header keeps clear of it. */}
      <div
        class="@container px-4 py-3 md:px-8 lg:px-10"
        style={{
          "padding-inline-end":
            props.search().task !== undefined && !wide() && !phone()
              ? `${panelWidth() + 16}px`
              : undefined,
        }}
      >
        <PageHeader
          size="compact"
          title={
            <>
              <span class="sr-only">{t`${props.project.name} board`}</span>
              <span aria-hidden="true">{props.project.name}</span>
            </>
          }
          count={
            filtered()
              ? t`Showing ${shown()} of ${all()}`
              : plural(all(), { one: "# task", other: "# tasks" })
          }
          actions={
            <Show when={editable() && !phone()}>
              {/* Short of room (the panel open beside it), the button keeps its icon only. */}
              <Button
                variant="primary"
                icon={Plus}
                class="@max-header:hidden"
                onClick={() => update({ new: "task" })}
              >
                {t`New task`}
              </Button>
              <IconButton
                variant="primary"
                icon={Plus}
                label={t`New task`}
                class="@header:hidden"
                onClick={() => update({ new: "task" })}
              />
            </Show>
          }
          toolbar={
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
                  options: PRIORITY_ORDER.map((value) => ({
                    value,
                    label: priorityNames()[value],
                  })),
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
              size="base"
              end={
                <Show when={filtered() && props.search().view === undefined}>
                  <Button size="sm" variant="ghost" onClick={() => setSavingView(true)}>
                    {t`Save view`}
                  </Button>
                </Show>
              }
              after={
                <>
                  <Show when={(savedViews.data ?? []).length > 0}>
                    <SegmentedControl
                      label={t`Saved views`}
                      value={props.search().view ?? ""}
                      onChange={(value) => {
                        const saved = savedViews.data?.find((candidate) => candidate.id === value)
                        props.setSearch(
                          saved === undefined ? {} : { ...saved.filter, view: saved.id },
                        )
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
                  <Show when={currentView() !== undefined && online()}>
                    <Menu
                      placement="bottom-end"
                      entries={[
                        {
                          label: t`Rename view…`,
                          icon: Pencil,
                          onSelect: () => setViewEdit("rename"),
                        },
                        {
                          label: t`Delete view…`,
                          icon: Trash2,
                          danger: true,
                          onSelect: () => setViewEdit("delete"),
                        },
                      ]}
                      trigger={(trigger) => (
                        <IconButton
                          {...trigger}
                          label={t`Options for the view ${currentView()?.name ?? ""}`}
                          icon={Ellipsis}
                          size="sm"
                        />
                      )}
                    />
                  </Show>
                </>
              }
            />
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
            {/* Filters the server refuses fail every time: asking again cannot help, clearing can. */}
            <Show
              when={filtered() && errorKind(view.error) === "validation"}
              fallback={
                <ErrorState
                  title={t`The board could not load`}
                  description={t`Check your connection and try again.`}
                  onRetry={() => void view.refetch()}
                />
              }
            >
              <div role="alert">
                <EmptyState
                  icon={CircleAlert}
                  title={t`These filters do not work`}
                  description={t`The address holds a filter the board cannot use.`}
                  actions={<Button onClick={() => props.setSearch({})}>{t`Clear filters`}</Button>}
                />
              </div>
            </Show>
          </div>
        }
      >
        <Show when={view.data !== undefined}>
          <ColumnStrip
            columns={columns()}
            board={() => board}
            onJump={(columnId) => {
              const target = board?.querySelector<HTMLElement>(`[data-column-id="${columnId}"]`)
              target?.scrollIntoView({ inline: "start", block: "nearest", behavior: motion() })
            }}
          />
          <div class="relative flex min-h-0 flex-1 flex-col">
            {/* Over the empty board, not above it: typing does not push the columns down. */}
            <Show when={filtered() && shown() === 0 && !view.isPlaceholderData}>
              <p
                class="absolute start-1/2 top-16 z-10 -translate-x-1/2 rounded-lg bg-surface px-4 py-3 text-base text-fg-subtle shadow-lg ring-1 ring-line"
                role="status"
              >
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
                      filtered={filtered()}
                      drag={drag}
                      exposeReveal={(reveal) => reveals.set(column().id, reveal)}
                      quickAddRef={(element) => quickAdds.set(column().id, element)}
                      onQuickAddEscape={() => {
                        const from = addedFrom
                        addedFrom = undefined
                        if (from !== undefined) focusCard(from)
                      }}
                      onQuickAdd={(title) =>
                        create
                          .mutateAsync({ title, columnId: column().id as ColumnId })
                          .then(showAdded)
                      }
                      loadingMore={loading().has(column().id)}
                      onLoadMore={() => void loadNext(column().id)}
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
                                    icon: selected().has(id) ? SquareX : SquareCheck,
                                    onSelect: () => toggleSelected(id, !selected().has(id)),
                                  },
                                  { type: "separator" as const },
                                  ...(editable() ? [reorderMenu(id)] : []),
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
                  class="flex h-10 w-64 shrink-0 items-center gap-2 rounded-lg border border-dashed border-line px-3 text-sm font-medium text-fg-subtle hover:bg-tint hover:text-fg pointer-coarse:min-h-11"
                  onClick={() => setColumnEdit({ kind: "new" })}
                >
                  <Plus size={16} aria-hidden="true" />
                  {t`Add column`}
                </button>
              </Show>
            </Board>
          </div>
        </Show>
      </Show>
      <BulkBar
        count={selected().size}
        columns={columns()}
        editable={editable()}
        onMove={(columnId) => {
          // The bar goes with the selection: focus follows the first moved card, and the move
          // is said, since nothing else on screen tells a screen reader.
          const ids = [...selected()]
          const name = columns().find((column) => column.id === columnId)?.name ?? ""
          for (const id of ids) moving.add(id)
          void moveMany
            .mutateAsync({ taskIds: ids as Array<TaskId>, columnId: columnId as ColumnId })
            .catch(() => undefined)
            .finally(() => ids.forEach((id) => moving.delete(id)))
          setSelected(new Set<string>())
          announce(
            ids.length === 1
              ? t`Moved ${taskKey(ids[0] ?? "")} to ${name}.`
              : t`Moved ${ids.length} tasks to ${name}.`,
          )
          focusCard(ids[0], "title", columnId)
        }}
        onAssign={(userId) => {
          const ids = [...selected()] as Array<TaskId>
          const name = memberNames().get(userId) ?? ""
          bulk.mutateAsync({ _tag: "assign", taskIds: ids, add: [userId as UserId] }).then(
            () =>
              announce(
                ids.length === 1
                  ? t`Assigned ${taskKey(ids[0] ?? "")} to ${name}.`
                  : t`Assigned ${ids.length} tasks to ${name}.`,
              ),
            // The mutation's toast says it failed.
            () => undefined,
          )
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
        title={
          // The key shows; the dialog's name carries the title too.
          <span
            ref={(element) => {
              panelTitle = element
              // The board outlives each panel: it does not keep the last one's elements.
              onCleanup(() => {
                if (panelTitle === element) panelTitle = undefined
              })
            }}
          >
            {shownKey()}
            <Show when={shownTitle()}>{(title) => <span class="sr-only">: {title()}</span>}</Show>
          </span>
        }
        actions={
          <LinkButton
            variant="ghost"
            size="sm"
            icon={ArrowUpRight}
            href={taskHref(props.project.key, panelTask() ?? 0)}
          >
            {t`Open as page`}
          </LinkButton>
        }
      >
        {/* Solid Query suspends while a task first loads: the boundary is here, so the board
            stays on screen behind the panel. */}
        <Suspense fallback={<TaskSkeleton />}>
          <Show when={panelTask()} keyed>
            {(number) => (
              <TaskLoader project={props.project} number={number}>
                {(task) => {
                  createEffect(() => setLoadedTitle(task().title))
                  return (
                    <TaskDetailView
                      task={task()}
                      projectWritable={rights().write}
                      members={members.data ?? []}
                      labels={labels.data ?? []}
                      columns={columns()}
                      comment={props.search().comment}
                    />
                  )
                }}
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
        onCreated={showAdded}
      />
      <ColumnDialog
        edit={columnEdit()}
        onClose={() => setColumnEdit(undefined)}
        onSave={saveColumn}
      />
      <SaveViewDialog open={savingView()} onOpenChange={setSavingView} onSave={saveView} />
      <SaveViewDialog
        open={viewEdit() === "rename"}
        renaming={currentView()?.name}
        onOpenChange={(open) => setViewEdit(open ? "rename" : undefined)}
        onSave={renameView}
      />
      <ConfirmDialog
        open={viewEdit() === "delete"}
        onOpenChange={(open) => setViewEdit(open ? "delete" : undefined)}
        title={t`Delete the view “${currentView()?.name ?? ""}”?`}
        description={t`The tasks stay as they are.`}
        confirmLabel={t`Delete view`}
        danger
        onConfirm={deleteView}
      />
    </div>
  )
}

/** Names the filters shown now as a saved view of the project, or gives a saved view a new name. */
const SaveViewDialog = (props: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSave: (name: string) => Promise<unknown>
  /** The name of the view being renamed. */
  renaming?: string
}) => {
  const formId = createUniqueId()
  const [name, setName] = createSignal("")
  createEffect(() => {
    if (props.open) setName(props.renaming ?? "")
  })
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
      title={props.renaming === undefined ? t`Save view` : t`Rename view`}
      description={t`Only you see it; switch to it from the board.`}
      footer={
        <>
          <Button onClick={() => props.onOpenChange(false)}>{t`Cancel`}</Button>
          <Button type="submit" form={formId} variant="primary" loading={pending()}>
            {props.renaming === undefined ? t`Save view` : t`Rename`}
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
      class="fixed inset-x-4 bottom-20 z-40 mx-auto flex max-w-max items-center gap-1 rounded-xl bg-surface p-1.5 ps-3.5 shadow-lg ring-1 ring-line toast-motion forced-colors:bg-[Canvas] forced-colors:outline-1 forced-colors:outline-solid md:bottom-6"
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

/**
 * Phones show one column at a time: a strip of the column names with their counts says how many
 * there are and which one is in view, follows the board as it scrolls, and jumps to a column.
 */
const ColumnStrip = (props: {
  columns: BoardView["columns"]
  board: () => HTMLElement | undefined
  onJump: (columnId: string) => void
}) => {
  const [current, setCurrent] = createSignal<string>()
  let strip: HTMLElement | undefined
  onMount(() => {
    const board = props.board()
    if (board === undefined) return
    let frame = 0
    // The column whose start is nearest the board's scroll position is the one in view.
    const follow = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        let best: string | undefined
        let distance = Number.POSITIVE_INFINITY
        const start =
          board.scrollLeft + Number.parseFloat(getComputedStyle(board).scrollPaddingLeft) || 0
        for (const column of board.querySelectorAll<HTMLElement>("[data-column-id]")) {
          const gap = Math.abs(column.offsetLeft - start)
          if (gap < distance) {
            distance = gap
            best = column.dataset["columnId"]
          }
        }
        setCurrent(best)
      })
    }
    follow()
    board.addEventListener("scroll", follow, { passive: true })
    onCleanup(() => {
      cancelAnimationFrame(frame)
      board.removeEventListener("scroll", follow)
    })
  })
  // The strip keeps the current name in sight.
  createEffect(() => {
    const id = current()
    if (id === undefined || strip === undefined) return
    strip
      .querySelector(`[data-strip-column="${id}"]`)
      ?.scrollIntoView({ inline: "nearest", block: "nearest" })
  })
  return (
    <nav
      ref={(element) => (strip = element)}
      aria-label={t`Columns`}
      class="flex shrink-0 gap-1 overflow-x-auto px-4 pt-3 [scrollbar-width:none] md:hidden"
    >
      <For each={props.columns}>
        {(column) => (
          <button
            type="button"
            data-strip-column={column.id}
            aria-current={current() === column.id ? "true" : undefined}
            class="flex h-8.5 shrink-0 items-center gap-1.5 rounded-full px-3 text-sm whitespace-nowrap text-fg-subtle hover:bg-tint aria-[current]:bg-tint aria-[current]:font-medium aria-[current]:text-fg-strong pointer-coarse:min-h-11"
            onClick={() => props.onJump(column.id)}
          >
            <span dir="auto">{column.name}</span>
            <span class="text-xs tabular-nums">{column.taskCount}</span>
          </button>
        )}
      </For>
    </nav>
  )
}
