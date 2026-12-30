import { Banner } from "@audit/kit/banner"
import { Button, IconButton, LinkButton } from "@audit/kit/button"
import { EmptyState, ErrorState } from "@audit/kit/empty"
import { page } from "@audit/kit/recipes.ts"
import { announce } from "@audit/web-core/announce"
import { errorKind } from "@audit/web-core/errors"
import { boardsQuery } from "@audit/web-core/queries"
import { t } from "@lingui/core/macro"
import type { BoardId, ColumnId } from "@audit/domain/ids"
import { deleteTasksLater } from "@audit/web-core/board/delete-later"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import CircleAlert from "lucide-solid/icons/circle-exclamation-point"
import Columns3 from "lucide-solid/icons/columns-3"
import Plus from "lucide-solid/icons/plus"
import X from "lucide-solid/icons/x"
import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  Show,
  Suspense,
  type Accessor,
} from "solid-js"
import { holdFocus } from "../lib/hold-focus.ts"
import { lazy } from "../lib/lazy.ts"
import { useOnline, useSingleKeys } from "../lib/reactive.ts"
import { ArchivedBanner } from "../projects/archived-banner.tsx"
import { projectRights, ProjectSkeleton, useProject } from "../projects/project-context.tsx"
import { useProjectTopBar } from "../projects/project-top-bar.tsx"
import { usePageTitle } from "../shell/page-title.ts"
import { usePaletteCommands } from "../shell/palette.tsx"
import { StayShown } from "../lib/stay-shown.tsx"
import { useBoardData, type BoardScope } from "./board-data.ts"
import { createBoardDialogs } from "./board-dialogs.tsx"
import { BoardGrid } from "./board-grid.tsx"
import { BoardHeader } from "./board-header.tsx"
import { createBoardKeyboard } from "./board-keyboard.ts"
import { createBoardPanel, numberedTasks } from "./board-panel.tsx"
import { createBoardReorder } from "./board-reorder.ts"
import { patched, type BoardSearch, type SearchPatch } from "./board-search.ts"
import { createBoardSelection, scrollMotion } from "./board-selection.ts"
import { BulkBar } from "./bulk-bar.tsx"
import { ColumnStrip } from "./column-strip.tsx"

const BoardSwitch = lazy(() => import("./board-switch.tsx"))
const PhoneBoardSwitch = lazy(() =>
  import("./board-switch.tsx").then((module) => ({ default: module.PhoneBoardSwitch })),
)
const PageViewers = lazy(() =>
  import("./presence.tsx").then((module) => ({ default: module.PageViewers })),
)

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
  const [boardTitle, setBoardTitle] = createSignal<string>()
  usePageTitle(() => openTitle() ?? boardTitle() ?? t`${project().name!} board`)
  return (
    <Show
      when={props.search().board ?? project().defaultBoardId}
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
          <StayShown>
            <BoardScreen
              {...props}
              project={project()}
              boardId={boardId as BoardId}
              onTitle={setOpenTitle}
              onBoardTitle={setBoardTitle}
            />
          </StayShown>
        </Suspense>
      )}
    </Show>
  )
}

/**
 * The board of one project: the parts below each own one concern (data, selection, reorder and
 * drag, keyboard, dialogs, panel); this screen wires them and draws the page around the columns.
 */
const BoardScreen = (
  props: BoardPageProps &
    BoardScope & {
      /** Names the open task for the tab, `undefined` when none is. */
      onTitle: (title: string | undefined) => void
      /** Names the board for the tab and the heading, once the project has several. */
      onBoardTitle: (title: string | undefined) => void
    },
) => {
  const online = useOnline()
  const singleKeys = useSingleKeys()
  const queryClient = useQueryClient()
  const rights = () => projectRights(props.project)
  const boards = useQuery(() => boardsQuery(props.project.id))
  // The board's own name, once the project has more than one board and this one is among them.
  // A memo: the trail is drawn again only when the name changes, not each time the boards' query
  // stirs (the switch it draws asks for the boards too, which drew it again, without end).
  const boardName = createMemo(() => {
    if (!boards.isSuccess || boards.data.length < 2) return undefined
    return boards.data.find((board) => board.id === props.boardId)?.name
  })
  const label = () => {
    const name = boardName()
    return name === undefined
      ? t`${props.project.name!} board`
      : t`${props.project.name!} board: ${name}`
  }
  createEffect(() => props.onBoardTitle(boardName() === undefined ? undefined : label()))
  onCleanup(() => props.onBoardTitle(undefined))
  const data = useBoardData(props)
  /** The board is gone, or restricted to others: the address cannot show it. */
  const missing = () =>
    data.view.isError &&
    data.view.data === undefined &&
    ["notFound", "forbidden"].includes(errorKind(data.view.error))
  const editable = () => rights().write && online() && !missing()
  const manageable = () => rights().manage && props.project.status === "active" && online()
  const update = (patch: SearchPatch, replace = false) =>
    props.setSearch(patched(props.search(), patch), { replace })
  // Clearing the filters stays on the same board.
  const clear = () => {
    const board = props.search().board
    props.setSearch(board === undefined ? {} : { board })
  }
  const newTask = () => update({ new: "task" })
  const switchTo = (board: string) => {
    const name = boards.data?.find((candidate) => candidate.id === board)?.name
    if (name !== undefined) announce(t`${name} board`)
    props.setSearch(board === props.project.defaultBoardId ? {} : { board })
    // The screen and its top bar are drawn again for the board picked: its switch takes the focus
    // the menu would have given back to the one that is gone. The phone's and the trail's are both
    // there, one of them hidden.
    holdFocus(() =>
      [...document.querySelectorAll<HTMLElement>("[data-board-switch]")].find(
        (element) => element.getClientRects().length > 0,
      ),
    )
  }
  const selection = createBoardSelection({ key: props.boardId }, data)
  const reorder = createBoardReorder(data, selection)
  const keyboard = createBoardKeyboard({ data, selection, reorder, editable, newTask })
  const dialogs = createBoardDialogs({
    scope: props,
    clear,
    update,
    data,
    selection,
    writable: () => rights().write,
    online,
  })
  const panel = createBoardPanel({
    tasks: numberedTasks({
      project: props.project,
      search: props.search,
      go: (task, replace) => update({ task, comment: undefined }, replace),
      members: () => data.members.data ?? [],
      labels: () => data.labels.data ?? [],
      columns: data.columns,
    }),
    data,
    selection,
    onTitle: (title) => props.onTitle(title),
  })

  usePaletteCommands(() => [
    ...(editable()
      ? [
          {
            id: "create-task",
            label: t`Create task`,
            icon: Plus,
            shortcut: singleKeys() ? "N" : undefined,
            keywords: [t`New task`],
            onSelect: newTask,
          },
        ]
      : []),
    ...(data.filtered()
      ? [{ id: "clear-filters", label: t`Clear filters`, icon: X, onSelect: clear }]
      : []),
    // The project's other boards, once it has several (and this one is among them).
    ...(boardName() === undefined
      ? []
      : (boards.data ?? [])
          .filter((board) => board.id !== props.boardId)
          .map((board) => ({
            id: `board:${board.id}`,
            label: t`Open the board ${board.name}`,
            icon: Columns3,
            onSelect: () => switchTo(board.id),
          }))),
  ])
  // One crumb for the board: "Board" with a single board, the board's own name and its switch
  // with several (never "Board / Board").
  useProjectTopBar({
    project: () => props.project,
    page: () => (boardName() === undefined ? t`Board` : undefined),
    path: () => "board",
    after: () =>
      boardName() === undefined ? undefined : (
        <Suspense>
          <BoardSwitch projectId={props.project.id} current={props.boardId} onChange={switchTo} />
        </Suspense>
      ),
    phoneTitle: () => (
      <Suspense
        fallback={
          <p class="min-w-0 truncate text-base font-medium text-fg-strong">{props.project.name}</p>
        }
      >
        <PhoneBoardSwitch
          projectId={props.project.id}
          current={props.boardId}
          title={props.project.name!}
          onChange={switchTo}
        />
      </Suspense>
    ),
    actions: () => (
      <>
        <Suspense>
          <PageViewers projectId={props.project.id} />
        </Suspense>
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
      </>
    ),
  })

  return (
    <div
      // A short window: the page grows and `main` scrolls (`styles.css`).
      class="flex min-h-0 flex-1 flex-col short:flex-none"
      onFocusIn={keyboard.onFocusIn}
      onFocusOut={keyboard.onFocusOut}
      style={{
        "padding-inline-end": panel.room() === 0 ? undefined : `${panel.room()}px`,
      }}
    >
      <BoardHeader
        project={props.project}
        boardId={props.boardId}
        label={label()}
        searchLabel={t`Search this board`}
        search={props.search()}
        setSearch={props.setSearch}
        update={update}
        data={data}
        ready={data.view.data !== undefined && !data.view.isPlaceholderData}
        dialogs={dialogs}
        editable={editable()}
        online={online()}
        phone={panel.phone()}
        cover={panel.cover()}
      />
      <ArchivedBanner project={props.project}>
        {t`Its board can be read but not changed.`}
      </ArchivedBanner>
      <Show when={props.project.status === "active" && !rights().write}>
        <div class="px-4 pt-3 md:px-8 lg:px-10">
          <Banner tone="info">
            {t`You can view this board. Ask a project manager if you need to change it.`}
          </Banner>
        </div>
      </Show>
      <Show
        when={!(data.view.isError && data.view.data === undefined)}
        fallback={
          <div class={page.frame}>
            {/* Filters the server refuses fail every time: asking again cannot help, clearing can. */}
            <Show
              when={data.filtered() && errorKind(data.view.error) === "validation"}
              fallback={
                <Show
                  when={missing()}
                  fallback={
                    <ErrorState
                      title={t`The board could not load`}
                      description={t`Check your connection and try again.`}
                      onRetry={() => void data.view.refetch()}
                    />
                  }
                >
                  <div role="alert">
                    <EmptyState
                      icon={CircleAlert}
                      title={t`This board does not exist or you cannot see it`}
                      description={t`It may have been deleted, or kept to some people of the project.`}
                      actions={
                        <LinkButton href={`/p/${props.project.slug!}/board`}>
                          {t`Open the project's board`}
                        </LinkButton>
                      }
                    />
                  </div>
                </Show>
              }
            >
              <div role="alert">
                <EmptyState
                  icon={CircleAlert}
                  title={t`These filters do not work`}
                  description={t`The address holds a filter the board cannot use.`}
                  actions={<Button onClick={clear}>{t`Clear filters`}</Button>}
                />
              </div>
            </Show>
          </div>
        }
      >
        <Show when={data.view.data !== undefined}>
          <ColumnStrip
            columns={data.columns()}
            board={selection.board}
            menu={
              manageable()
                ? (columnId) => {
                    const index = data.columns().findIndex((column) => column.id === columnId)
                    const column = data.columns()[index]
                    return column === undefined ? [] : dialogs.columnMenu(column, index)
                  }
                : undefined
            }
            onJump={(columnId) => {
              const target = selection
                .board()
                ?.querySelector<HTMLElement>(`[data-column-id="${columnId}"]`)
              target?.scrollIntoView({
                inline: "start",
                block: "nearest",
                behavior: scrollMotion(),
              })
              // The keyboard goes along: to the column's first card, or its "Add a task" when it
              // has none. Left on the strip, the next Tab would go back to the first column.
              const first = data.lanes()[columnId]?.[0]
              if (first !== undefined) selection.focusCard(first, "title", columnId)
              else selection.quickAdds.get(columnId)?.focus({ preventScroll: true })
            }}
          />
          <div class="relative flex min-h-0 flex-1 flex-col short:flex-none">
            {/* Over the empty board, not above it: typing does not push the columns down. Not a
                live region: the header's count says what the filters left. */}
            <Show when={data.filtered() && data.shown() === 0 && !data.view.isPlaceholderData}>
              <p
                data-board-empty=""
                class="absolute start-1/2 top-16 z-10 -translate-x-1/2 rounded-lg bg-surface px-4 py-3 text-base text-fg-subtle shadow-lg ring-1 ring-line"
              >
                {t`No tasks match these filters.`}{" "}
                <button
                  type="button"
                  class="rounded-sm font-medium text-link hover:underline"
                  onClick={clear}
                >
                  {t`Clear filters`}
                </button>
              </p>
            </Show>
            <BoardGrid
              data={data}
              boardId={props.boardId}
              labels={data.labels.data}
              openKey={props.search().task}
              keyOf={(task) => task.number}
              onOpen={panel.open}
              dim={data.view.isPlaceholderData}
              selection={selection}
              reorder={reorder}
              keyboard={keyboard}
              columnMenu={manageable() ? dialogs.columnMenu : undefined}
              onNewColumn={manageable() ? dialogs.newColumn : undefined}
              onQuickAdd={(title, columnId) =>
                data.create({ title, columnId: columnId as ColumnId }).then(dialogs.showAdded)
              }
              editable={editable()}
              writable={rights().write}
              online={online()}
            />
          </div>
        </Show>
      </Show>
      <BulkBar
        data={data}
        selection={selection}
        targets={data.columns()}
        onMove={reorder.moveSelected}
        onDelete={(ids, label) => {
          keyboard.leave(ids)
          deleteTasksLater(queryClient, ids, label)
        }}
        editable={editable()}
        labels={data.labels.data}
      />
      {panel.element}
      {dialogs.element}
    </div>
  )
}
