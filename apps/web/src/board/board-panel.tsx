import type { Member } from "@audit/domain/identity/schema"
import type { TaskId } from "@audit/domain/ids"
import { shortTaskRef } from "@audit/domain/projects/refs"
import type { Label, ProjectSummary } from "@audit/domain/projects/schema"
import type { BoardView, TaskCard } from "@audit/domain/tasks/schema"
import { LinkButton } from "@audit/kit/button"
import { createMedia, PHONE } from "@audit/kit/media.ts"
import { SidePanel } from "@audit/kit/sheet"
import { cardStep, locate } from "@audit/web-core/board/model"
import { taskHref, taskPageHref } from "@audit/web-core/entity-links"
import { labelsQuery, projectsQuery, taskDetailQuery } from "@audit/web-core/queries"
import { isStrayTyping, registerShortcut } from "@audit/web-core/shortcuts/keys"
import { taskPageQuery } from "@audit/web-core/tasks/queries"
import { t } from "@lingui/core/macro"
import ArrowUpRight from "lucide-solid/icons/arrow-up-right"
import { type QueryClient, useQuery, useQueryClient } from "@tanstack/solid-query"
import {
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  onMount,
  Show,
  Suspense,
  type Accessor,
  type JSX,
} from "solid-js"
import { lazy } from "../lib/lazy.ts"
import { useSidebarRail } from "../shell/sidebar-rail.ts"
import type * as DetailModule from "../tasks/task-detail.tsx"
import type { TaskDetailProps } from "../tasks/task-detail.tsx"
import type * as PresenceModule from "./presence.tsx"
import { TaskLoader, TaskSkeleton } from "../tasks/task-loader.tsx"
import { StayShown } from "../lib/stay-shown.tsx"
import { scrollMotion, type BoardSelection, type LaneData } from "./board-selection.ts"
import { boardColumnsQuery } from "./columns-query.ts"

/**
 * The task's fields and text, about a fifth of the board's scripts, are not part of the board's
 * first load: they come once the board is drawn and the browser is idle, at the first pointer or
 * focus on the board, or when a task opens, whichever is first. Inside the panel's own `Suspense`.
 * The faces of who else has the task open come with them: a chunk still on its way when the
 * panel opens would hold the panel back.
 */
let detail: typeof DetailModule | undefined
let presence: typeof PresenceModule | undefined
const loadDetail = () =>
  Promise.all([import("../tasks/task-detail.tsx"), import("./presence.tsx")]).then(
    ([loadedDetail, loadedPresence]) => {
      detail = loadedDetail
      presence = loadedPresence
      return loadedDetail
    },
  )
const LazyDetailView = lazy(() =>
  loadDetail().then((module) => ({ default: module.TaskDetailView })),
)
const LazyViewers = lazy(() => loadDetail().then(() => ({ default: presence!.TaskViewers })))
/*
 * Once the code is in, the fields and faces are drawn in the same pass as the panel: `lazy` waits
 * for its promise on each first draw, a frame later.
 */
const TaskDetailView = (props: TaskDetailProps) => {
  const loaded = detail
  return (
    <>
      {loaded === undefined ? <LazyDetailView {...props} /> : <loaded.TaskDetailView {...props} />}
    </>
  )
}
const TaskViewers = (props: { taskId: string }) => {
  const loaded = presence
  return (
    <>{loaded === undefined ? <LazyViewers {...props} /> : <loaded.TaskViewers {...props} />}</>
  )
}

/** The task panel's width on this device. */
const PANEL_WIDTH_KEY = "audit.taskPanel.width"
const PANEL_WIDTH = 440
/** Longer than any browser takes to scroll the board back smoothly. */
const SCROLL_BACK_MS = 800

/** How the address names the open task: its number on a board, its id where projects mix. */
export type TaskKey = string | number

/** Which task the panel shows, as the address names it, and how it is drawn. */
export interface PanelTasks {
  readonly open: Accessor<TaskKey | undefined>
  readonly comment: Accessor<string | undefined>
  /** Opens a task (`undefined`: closes the panel), replacing the history entry when `replace`. */
  readonly go: (key: TaskKey | undefined, replace?: boolean) => void
  readonly keyOf: (task: TaskCard) => TaskKey
  /** The panel's title: the task's name, its card when the page shows it. */
  readonly name: (key: TaskKey, card: TaskCard | undefined) => string
  readonly href: (key: TaskKey, card: TaskCard | undefined) => string
  /** The task's fields; `onTitle` hears its title once it is loaded. */
  readonly body: (key: TaskKey, onTitle: (title: string) => void) => JSX.Element
  /** Asks for what `body` reads first, as it reads it, before `body` is drawn. */
  readonly prefetch: (queryClient: QueryClient, key: TaskKey) => void
}

/** The side panel with the open task, and the room the board makes for it. */
export interface BoardPanel {
  readonly element: JSX.Element
  /** The width the board leaves for the panel: from 1280 px, once the panel is in. */
  readonly room: Accessor<number>
  /** The width the panel covers at the board's end below 1280 px, when it is open there. */
  readonly cover: Accessor<number | undefined>
  readonly phone: Accessor<boolean>
  /** Opens a card's task, asking for it and its fields' code before the address changes. */
  readonly open: (task: TaskCard) => void
}

export const createBoardPanel = (options: {
  readonly tasks: PanelTasks
  readonly data: LaneData
  readonly selection: BoardSelection
  /** Names the open task for the tab, `undefined` when none is. */
  readonly onTitle: (title: string | undefined) => void
}): BoardPanel => {
  const { tasks: shown, data, selection } = options
  const open = () => shown.open() !== undefined
  onMount(() => {
    const preload = () => {
      stop()
      void loadDetail()
    }
    const idle = window.requestIdleCallback?.(preload) ?? window.setTimeout(preload, 200)
    const stop = () => {
      window.cancelIdleCallback?.(idle)
      window.clearTimeout(idle)
      document.removeEventListener("pointerdown", preload, true)
      document.removeEventListener("focusin", preload, true)
    }
    document.addEventListener("pointerdown", preload, true)
    document.addEventListener("focusin", preload, true)
    onCleanup(stop)
  })
  // From 1280 px the board makes room for the panel instead of going under it.
  const phone = createMedia(PHONE)
  const wide = createMedia("(min-width: 80rem)")
  const [width, setWidth] = createSignal(
    Number(localStorage.getItem(PANEL_WIDTH_KEY)) || PANEL_WIDTH,
  )
  // The task the panel shows: the last one opened, kept while the panel slides out, so it does
  // not empty itself on the way.
  const [panelTask, setPanelTask] = createSignal(shown.open())
  const queryClient = useQueryClient()
  createEffect(() => {
    const key = shown.open()
    if (key === undefined) return
    setPanelTask(key)
    // Also for a task the address opens (a link, back, Up and Down): asked for while the panel
    // paints its frame, not after.
    void loadDetail()
    shown.prefetch(queryClient, key)
  })
  /**
   * Each opening of the panel, and each task it moves to while open, is a turn. The task's fields,
   * which take far longer to build than the panel, are drawn a turn late: opening paints the
   * panel's frame and a skeleton at once, and the fields right after that paint. Closing is no
   * turn, so the panel keeps its fields while it slides out.
   */
  const opened = createMemo(open)
  let turns = 0
  const turn = createMemo((previous: number) => (opened() ? (panelTask(), ++turns) : previous), 0)
  const [drawnTurn, setDrawnTurn] = createSignal(turn())
  createEffect(
    on(
      turn,
      (now) => {
        let timer = 0
        // After the paint this frame ends with, not before it.
        const frame = requestAnimationFrame(() => {
          timer = window.setTimeout(() => setDrawnTurn(now))
        })
        onCleanup(() => {
          cancelAnimationFrame(frame)
          window.clearTimeout(timer)
        })
      },
      { defer: true },
    ),
  )
  const cardOf = (key: TaskKey | undefined) => {
    for (const task of data.tasks().values()) if (shown.keyOf(task) === key) return task
    return undefined
  }
  // The card is found by its key once; after that, by its id while it keeps that key.
  let lastShown: TaskCard | undefined
  const shownCard = createMemo(() => {
    const key = panelTask()
    if (key === undefined) return undefined
    const tasks = data.tasks()
    const known = lastShown === undefined ? undefined : tasks.get(lastShown.id)
    if (known !== undefined && shown.keyOf(known) === key) return (lastShown = known)
    return (lastShown = cardOf(key))
  })
  const shownRef = () => {
    const key = panelTask()
    return key === undefined ? "" : shown.name(key, shownCard())
  }
  const openId = () => (open() ? shownCard()?.id : undefined)
  /** The title of the task the panel loaded, for a task the board does not show (filtered out). */
  const [loadedTitle, setLoadedTitle] = createSignal("")
  const shownTitle = () => shownCard()?.title ?? loadedTitle()
  createEffect(() =>
    options.onTitle(!open() || shownTitle() === "" ? undefined : `${shownRef()} ${shownTitle()}`),
  )

  /** Where the board was before it moved for the open card, and where it moved to. */
  let scrolled: { from: number; to: number } | undefined
  /**
   * Where the board is on its way back to, until it is there: a card opened meanwhile finds it at
   * some place in between, which is not where the person had it.
   */
  let returning: number | undefined
  let returned = 0
  /**
   * The room the board keeps after the panel closed, while it is scrolled further than it could be
   * without it: dropped at once, it would cut the scroll short and the columns would jump.
   */
  const [kept, setKept] = createSignal(0)
  let stopKeeping = () => {}
  onCleanup(() => stopKeeping())
  /** Where the board's edge was while the panel was open: below 1280 px the sidebar is a rail. */
  let openLeft: number | undefined
  /**
   * The sidebar comes back as the panel goes and moves the board to the right: the board scrolls
   * as far in the frame it moves, so its columns stay where they are.
   */
  const followSidebar = (board: HTMLElement, from: number) => {
    // The sidebar is drawn again in the same task, after this: the board follows it there, before
    // any frame shows it moved.
    queueMicrotask(() => {
      // Not when it stays: setting the place would stop the way back under way.
      const shift = board.getBoundingClientRect().left - from
      if (shift !== 0) board.scrollLeft += shift
    })
  }
  /** The panel closed, with `room` made for it: the board goes back to where it was. */
  const restoreScroll = (room: number) => {
    const moved = scrolled
    scrolled = undefined
    const board = selection.board()
    if (board === undefined) return
    if (openLeft !== undefined) followSidebar(board, openLeft)
    openLeft = undefined
    const at = board.scrollLeft
    // Where the board can go once the room is gone; a board scrolled further goes back to there.
    const end = board.scrollWidth - board.clientWidth - room
    let target = Math.min(at, end)
    // Back to where it was only when it is where it was moved to, or still on its way there: a
    // board scrolled past either end by hand stays.
    const reachable = moved === undefined ? 0 : Math.min(moved.to, end + room)
    if (
      moved !== undefined &&
      at >= Math.min(moved.from, reachable) - 1 &&
      at <= Math.max(moved.from, reachable) + 1
    ) {
      target = moved.from
      returning = moved.from
      // Each way back has its own time: an earlier one running out must not end this one.
      window.clearTimeout(returned)
      returned = window.setTimeout(() => (returning = undefined), SCROLL_BACK_MS)
    }
    if (target !== at) board.scrollTo({ left: target, behavior: scrollMotion() })
    stopKeeping()
    if (board.scrollLeft <= end + 1) return
    setKept(room)
    const passed = () => {
      if (board.scrollLeft <= end + 1) stopKeeping()
    }
    board.addEventListener("scroll", passed, { passive: true })
    stopKeeping = () => {
      board.removeEventListener("scroll", passed)
      setKept(0)
    }
  }
  /** The panel's element, found from its title once it is drawn. */
  let panelTitle: HTMLElement | undefined
  /**
   * Whether the panel finished sliding in. Until then it covers the board, which keeps its full
   * width: making room at once would leave an empty strip where the panel has not arrived yet.
   */
  const [settled, setSettled] = createSignal(false)
  /**
   * The card of the task the panel shows, wherever it now is on the board; after Up or Down, the
   * one asked for, before the address (which the panel follows) names it.
   */
  let shownId: string | undefined
  /** Cards stepped over faster than the address follows, which names them on its way to the last. */
  const passed = new Set<string>()
  /** The task it was opened with. */
  let openedKey: TaskKey | undefined
  createEffect(
    on(opened, (isOpen) => {
      if (!isOpen) return
      openedKey = shown.open()
      shownId = undefined
      passed.clear()
    }),
  )
  // Only as the address moves: a change to the card shown must not undo a step on its way.
  createEffect(
    on(createMemo(openId), (id) => {
      if (id === undefined || passed.delete(id)) return
      shownId = id
    }),
  )
  const columnOf = (id: string | undefined) => {
    const column = id === undefined ? undefined : locate(data.lanes(), id)
    return column === undefined || selection.collapsed().has(column) ? undefined : column
  }
  /**
   * What takes the focus as the panel closes, at once, so the next key acts on it: the card it was
   * opened from, unless it went on to another task (Up, Down). A card in another column may be out
   * of view: `afterClose` brings it there.
   */
  const closesTo = () => {
    const card = shownId === undefined ? undefined : data.tasks().get(shownId)
    const column = columnOf(shownId)
    if (card === undefined || column === undefined || shown.keyOf(card) === openedKey)
      return undefined
    return column === columnOf(cardOf(openedKey)?.id)
      ? document.getElementById(`board-card-${shownId}`)
      : null
  }
  /**
   * Once the panel has left: focus that is nowhere goes to the task's card (it was drawn anew, in
   * the column a new status put it, or the task was opened by its address), else to the board's tab
   * stop or, with no card, the page's search. Not sooner: a focus that scrolls the card into view
   * would undo the board's way back.
   */
  const afterClose = (panel: HTMLElement | null | undefined) => {
    const id = shownId
    const column = columnOf(id)
    // Closed before the address followed the last step: its card may not be in view yet.
    if (id !== undefined && column !== undefined) selection.reveals.get(column)?.(id)
    const leaving = panel?.getAnimations() ?? []
    void Promise.allSettled(leaving.map((animation) => animation.finished)).then(() =>
      // The panel hands focus back in a task of its own after it is gone: after that one.
      window.setTimeout(() =>
        requestAnimationFrame(() => {
          if (open()) return
          const focus = document.activeElement
          if (focus !== null && focus !== document.body) return
          const next = columnOf(id) === undefined ? selection.tabStop() : id
          if (next !== undefined) selection.focusCard(next)
          else document.querySelector<HTMLElement>("main [role=search] input")?.focus()
        }),
      ),
    )
  }
  // Below 1280 px the panel covers the board: the sidebar gives up its width meanwhile.
  useSidebarRail(open)
  createEffect(
    on(open, (isOpen, wasOpen) => {
      if (!isOpen) {
        // Not as the page loads, nor for a filter: nothing closed, and the focus is not its to give.
        if (wasOpen !== true) return
        // The focus the panel gives back does not scroll, so the board goes back at once.
        restoreScroll(room())
        setSettled(false)
        afterClose(panelTitle?.closest<HTMLElement>("[role='dialog']"))
        return
      }
      requestAnimationFrame(() => {
        openLeft = selection.board()?.getBoundingClientRect().left
        const panel = panelTitle?.closest<HTMLElement>("[role='dialog']")
        const moving = panel?.getAnimations() ?? []
        void Promise.allSettled(moving.map((animation) => animation.finished)).then(() => {
          if (open()) setSettled(true)
        })
      })
    }),
  )
  // Kept as the panel closes until `restoreScroll` sees where the board is: `settled` goes after.
  const room = () => (!wide() ? 0 : settled() ? width() : kept())

  /**
   * Brings the open card's column fully into view beside the panel, when it is not: the board
   * moves by whole columns, so the first one shown starts at the board's edge, never cut mid-word.
   * `covered` is what the panel hides of the board while it slides in, before the board makes room.
   */
  const showBeside = (columnId: string, covered: number) => {
    const board = selection.board()
    if (board === undefined) return
    const column = board.querySelector<HTMLElement>(`[data-column-id="${columnId}"]`)
    if (column === null) return
    const style = getComputedStyle(board)
    const area = board.getBoundingClientRect()
    const left = area.left + Number.parseFloat(style.paddingInlineStart)
    const right = area.right - Number.parseFloat(style.paddingInlineEnd) - covered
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
    scrolled = { from: scrolled?.from ?? returning ?? current, to: target }
    board.scrollTo({ left: target, behavior: scrollMotion() })
  }
  // The open card comes into view beside the panel, also when the panel's width changes. The
  // board moves only when the card would be hidden, and together with the panel; once the board
  // made room it can go further, which only a card near its end needs.
  const beside = () => (wide() && open() ? width() : 0)
  createEffect(
    on([openId, beside, room], ([id, space, made]) => {
      // Below 1280 px the panel covers the board: there is nothing to make visible beside it.
      if (id === undefined || space === 0) return
      const column = locate(data.lanes(), id)
      if (column === undefined) return
      selection.reveals.get(column)?.(id)
      // After the paint that shows the panel: measuring the board must not delay it.
      requestAnimationFrame(() =>
        window.setTimeout(() => {
          if (openId() === id) showBeside(column, space - made)
        }),
      )
    }),
  )
  // Up and down in the panel open the card above or below in its column.
  onMount(() => {
    const stop = registerShortcut({
      keys: ["ArrowUp", "ArrowDown"],
      blocked: (event) =>
        !open() ||
        event.defaultPrevented ||
        isStrayTyping(event) ||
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
        // From the last one asked for: pressed again before the address follows, it goes on.
        const next = cardStep(data.lanes(), selection.collapsed(), shownId ?? id, event.key)
        const task = next === undefined ? undefined : data.tasks().get(next)
        if (task === undefined) return
        event.preventDefault()
        if (shownId === undefined || shownId === id) passed.clear()
        else passed.add(shownId)
        shownId = next
        shown.go(shown.keyOf(task), true)
      },
    })
    onCleanup(stop)
  })

  const element = (
    <SidePanel
      open={open()}
      onOpenChange={(next) => {
        if (!next) shown.go(undefined)
      }}
      // A comment link focuses that comment once it is drawn, not the panel's first control.
      focusOnOpen={shown.comment() === undefined}
      returnFocus={closesTo}
      width={width()}
      onWidthChange={(next) => {
        setWidth(next)
        localStorage.setItem(PANEL_WIDTH_KEY, String(next))
      }}
      title={
        // The key shows; the dialog's name carries the title too.
        <span
          ref={(title) => {
            panelTitle = title
            // The board outlives each panel: it does not keep the last one's elements.
            onCleanup(() => {
              if (panelTitle === title) panelTitle = undefined
            })
          }}
        >
          {shownRef()}
          <Show when={shownTitle()}>{(title) => <span class="sr-only">: {title()}</span>}</Show>
        </span>
      }
      actions={
        <>
          {/* Keyed: another task is another scope to join. With the fields, after the panel's
              first paint: joining starts the live connection anew. */}
          <Show when={drawnTurn() === turn() ? openId() : undefined} keyed>
            {(id) => (
              <Suspense>
                <TaskViewers taskId={id} />
              </Suspense>
            )}
          </Show>
          <LinkButton
            variant="ghost"
            size="sm"
            icon={ArrowUpRight}
            href={shown.href(panelTask() ?? 0, shownCard())}
          >
            {t`Open as page`}
          </LinkButton>
        </>
      }
    >
      {/* Solid Query suspends while a task first loads: the boundary is here, so the board
          stays on screen behind the panel. */}
      <Suspense fallback={<TaskSkeleton />}>
        <Show
          when={drawnTurn() === turn() ? panelTask() : undefined}
          keyed
          fallback={
            <Show when={panelTask() !== undefined}>
              <TaskSkeleton />
            </Show>
          }
        >
          {(key) => <StayShown>{shown.body(key, setLoadedTitle)}</StayShown>}
        </Show>
      </Suspense>
    </SidePanel>
  )

  return {
    element,
    room,
    cover: () => (open() && !wide() && !phone() ? width() + 16 : undefined),
    phone,
    open: (task) => {
      const key = shown.keyOf(task)
      passed.clear()
      void loadDetail()
      shown.prefetch(queryClient, key)
      shown.go(key)
    },
  }
}

/** Inside one project: the address names the open task by its number (`?task=34`). */
export const numberedTasks = (options: {
  readonly project: ProjectSummary
  readonly search: Accessor<{ readonly task?: number; readonly comment?: string }>
  readonly go: (task: number | undefined, replace?: boolean) => void
  readonly members: Accessor<ReadonlyArray<Member>>
  readonly labels: Accessor<ReadonlyArray<Label>>
  readonly columns: Accessor<BoardView["columns"]>
}): PanelTasks => ({
  open: () => options.search().task,
  comment: () => options.search().comment,
  go: (key, replace) => options.go(key === undefined ? undefined : Number(key), replace),
  keyOf: (task) => task.number,
  // Inside its own project a task is named by its number alone.
  name: (key) => shortTaskRef(Number(key)),
  href: (key) => taskHref(options.project.slug!, Number(key)),
  // As `TaskLoader` asks: a task that is not there says so at once.
  prefetch: (queryClient, key) =>
    void queryClient.prefetchQuery({
      ...taskPageQuery(options.project.slug!, Number(key)),
      retry: false,
    }),
  body: (key, onTitle) => (
    <TaskLoader project={options.project} number={Number(key)}>
      {(task) => {
        createEffect(() => onTitle(task().title))
        return (
          <TaskDetailView
            task={task()}
            projectWritable={options.project.status === "active"}
            members={options.members()}
            labels={options.labels()}
            columns={options.columns()}
            comment={options.search().comment}
          />
        )
      }}
    </TaskLoader>
  ),
})

/**
 * Where projects mix (My tasks): the address names the open task by its id (`?task=<id>`), and
 * the panel loads its project's labels and its board's columns itself.
 */
export const tasksById = (options: {
  readonly search: Accessor<{ readonly task?: string; readonly comment?: string }>
  readonly go: (task: string | undefined, replace?: boolean) => void
  readonly members: Accessor<ReadonlyArray<Member>>
}): PanelTasks => ({
  open: () => options.search().task,
  comment: () => options.search().comment,
  go: (key, replace) => options.go(key === undefined ? undefined : String(key), replace),
  keyOf: (task) => task.id,
  name: (_key, card) => card?.ref ?? (card === undefined ? "" : shortTaskRef(card.number)),
  href: (key, card) => (card === undefined ? `/t/${key}` : taskPageHref(card)),
  prefetch: (queryClient, key) => void queryClient.prefetchQuery(taskDetailQuery(key as TaskId)),
  body: (key, onTitle) => (
    <TaskById
      taskId={String(key) as TaskId}
      comment={options.search().comment}
      members={options.members()}
      onTitle={onTitle}
    />
  ),
})

/** A task loaded by its id with its project's labels and its board's columns. */
export const TaskById = (props: {
  taskId: TaskId
  comment: string | undefined
  members: ReadonlyArray<Member>
  onTitle: (title: string) => void
}) => {
  const task = useQuery(() => taskDetailQuery(props.taskId))
  const projects = useQuery(() => projectsQuery)
  const project = createMemo(() =>
    projects.data?.find((candidate) => candidate.id === task.data?.projectId),
  )
  const labels = useQuery(() => ({
    ...labelsQuery(task.data?.projectId ?? ("" as never)),
    enabled: task.data !== undefined,
    retry: false,
  }))
  const columns = useQuery(() => ({
    ...boardColumnsQuery(task.data?.boardId ?? ("" as never)),
    enabled: task.data !== undefined,
    retry: false,
  }))
  createEffect(() => {
    const title = task.data?.title
    if (title !== undefined) props.onTitle(title)
  })
  return (
    <Show when={task.data} fallback={<TaskSkeleton />}>
      {(shown) => (
        <TaskDetailView
          task={shown()}
          projectWritable={project()?.status === "active"}
          members={props.members}
          labels={labels.data ?? []}
          columns={columns.data?.columns ?? []}
          comment={props.comment}
        />
      )}
    </Show>
  )
}
