import type { TaskId } from "@audit/domain/ids"
import type { TaskCard } from "@audit/domain/tasks/schema"
import { Board } from "@audit/kit/board"
import { ContextMenu, type MenuEntry } from "@audit/kit/menu"
import { cx } from "@audit/kit/recipes.ts"
import { entityActions, offeredActions } from "@audit/web-core/actions/entity"
import { taskPageHref } from "@audit/web-core/entity-links"
import { keys, taskDetailQuery } from "@audit/web-core/queries"
import { t } from "@lingui/core/macro"
import { useQueryClient } from "@tanstack/solid-query"
import { useNavigate } from "@tanstack/solid-router"
import ArrowRightLeft from "lucide-solid/icons/arrow-right-left"
import Plus from "lucide-solid/icons/plus"
import SquareCheck from "lucide-solid/icons/square-check"
import SquareX from "lucide-solid/icons/square-x"
import { createMemo, createSelector, createSignal, For, onCleanup, Show } from "solid-js"
import { actionEntries } from "../actions/entity-menu.tsx"
import { ColumnView } from "./board-column.tsx"
import type { BoardColumn, BoardData } from "./board-data.ts"
import type { BoardKeyboard } from "./board-keyboard.ts"
import type { TaskKey } from "./board-panel.tsx"
import type { BoardReorder } from "./board-reorder.ts"
import type { BoardSelection } from "./board-selection.ts"
import { TaskCardView } from "./task-card.tsx"

/** What the columns and cards read: the board's, or My tasks' by category. */
export type GridData = Pick<
  BoardData,
  | "session"
  | "members"
  | "tasks"
  | "columns"
  | "column"
  | "lanes"
  | "taskName"
  | "memberNames"
  | "labelNames"
  | "filtered"
  | "loading"
  | "loadNext"
>

/**
 * The columns side by side, each with its cards, menu and quick add, then "Add column". A card
 * opens its task on click, selects with Ctrl/⌘ or Shift, and carries the task's menu.
 */
export const BoardGrid = (props: {
  data: GridData
  /** The open task as the address names it, and how a card is named there. */
  openKey: TaskKey | undefined
  keyOf: (task: TaskCard) => TaskKey
  onOpen: (task: TaskCard) => void
  /** Where projects mix (My tasks): each card's project, and its full name (`engineering#34`). */
  projectName?: (task: TaskCard) => string | undefined
  /** Lays the board out at less than full strength while another answer is on its way. */
  dim: boolean
  selection: BoardSelection
  reorder: Pick<BoardReorder, "drag" | "moveTo"> & Partial<Pick<BoardReorder, "menu">>
  keyboard: BoardKeyboard
  /** The board the columns are of, for components' column actions; none where boards mix. */
  boardId?: string
  /** A column's own menu entries; none when the person may not manage columns. */
  columnMenu?: (column: BoardColumn, index: number) => ReadonlyArray<MenuEntry>
  /** "Add column", for who may manage columns. */
  onNewColumn?: () => void
  /** Which cards a column holds, when not all of them. */
  columnNote?: (column: BoardColumn) => string | undefined
  /** Each column's quick add; none where cards are not added in a column. */
  onQuickAdd?: (title: string, columnId: string) => Promise<unknown>
  editable: boolean
  /** May write, online or not: the quick add fields stay, holding what is typed offline. */
  writable: boolean
  online: boolean
}) => {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const data = () => props.data
  const selection = () => props.selection
  const drag = () => props.reorder.drag

  // Components' actions on a column of this board, last in its menu (none where boards mix):
  // asked for when a column's menu first opens, they may come into it a moment later.
  const [columnMenuOpened, setColumnMenuOpened] = createSignal(false)
  const columnActions = (column: BoardColumn) => {
    const boardId = props.boardId
    return boardId === undefined || !columnMenuOpened()
      ? []
      : offeredActions("column", {
          kind: "column",
          id: column.id,
          title: column.name,
          parent: { kind: "board", id: boardId, title: t`Board` },
        })
  }
  const [menuTick, setMenuTick] = createSignal(0)
  const prefetchMenu = (id: string) =>
    void queryClient
      .prefetchQuery(taskDetailQuery(id as TaskId))
      .then(() => setMenuTick((tick) => tick + 1))
  const taskMenu = (task: TaskCard): ReadonlyArray<MenuEntry> => {
    menuTick()
    const editable = props.editable
    return actionEntries(
      entityActions(
        {
          queryClient,
          navigate: (href) => {
            // Once the menu let go: while it is open it holds focus, and would take it back from
            // the panel.
            if (href === taskPageHref(task)) afterMenu = () => props.onOpen(task)
            else void navigate({ href })
          },
        },
        // No `columns`: "Move to" is the board's own (below), which moves at once, says so and
        // keeps focus on the card.
        {
          kind: "task",
          task,
          within: props.projectName === undefined ? task.projectSlug : undefined,
        },
        {
          me: data().session.data ?? undefined,
          task: {
            detail: { data: queryClient.getQueryData(keys.task(task.id)), pending: false },
            members: { data: data().members.data, pending: data().members.isPending },
          },
        },
      ),
      (action) => editable || ["open", "watch", "copy-link", "copy-key"].includes(action.id),
    )
  }
  const moveEntry = (task: TaskCard): MenuEntry => ({
    type: "submenu",
    label: t`Move to`,
    icon: ArrowRightLeft,
    entries: data()
      .columns()
      .filter((column) => column.id !== task.columnId)
      .map((column) => ({
        label: column.name,
        onSelect: () => props.reorder.moveTo([task.id], column.id),
      })),
  })

  // One menu for the whole board, built for the card it opens on and only while it is open:
  // a card carries a plain "…" button instead of menus of its own.
  const [menuFor, setMenuFor] = createSignal<string>()
  const [menuOpen, setMenuOpen] = createSignal(false)
  /** What a menu entry does once the menu has closed. */
  let afterMenu: (() => void) | undefined
  let openMenuAt: ((anchor: HTMLElement, fromKeyboard: boolean) => void) | undefined
  const menuEntries = (): ReadonlyArray<MenuEntry> => {
    const id = menuFor()
    const task = id === undefined ? undefined : data().tasks().get(id)
    if (id === undefined || task === undefined) return []
    const selected = selection().selected().has(id)
    // A selection only leads to writes: who cannot write is not offered one.
    return props.editable
      ? [
          {
            label: selected ? t`Deselect` : t`Select`,
            icon: selected ? SquareX : SquareCheck,
            onSelect: () => selection().toggle(id, !selected),
          },
          { type: "separator" as const },
          moveEntry(task),
          ...(props.reorder.menu === undefined ? [] : [props.reorder.menu(id)]),
          ...taskMenu(task),
        ]
      : taskMenu(task)
  }

  // Each card listens to its own answer: a change of the tab stop, the selection, the open task
  // or the carried cards redraws the cards it concerns, not every card on the board.
  const isTabStop = createSelector(() => selection().tabStop())
  const isSelected = createSelector(
    () => selection().selected(),
    (id: string, selected) => selected.has(id),
  )
  const selecting = createMemo(() => selection().selected().size > 0)
  const isOpen = createSelector(() => props.openKey)
  const isCarried = createSelector(
    () => drag().state()?.ids,
    (id: string, ids) => ids?.includes(id) === true,
  )
  const hasMenu = createSelector(() => (menuOpen() ? menuFor() : undefined))

  const card = (id: string) => {
    const task = () => data().tasks().get(id)
    return (
      <Show when={task()}>
        {(shown) => {
          // The one place a card's element goes: focus in it is kept (see `keep`).
          let element: HTMLElement | undefined
          onCleanup(() => {
            if (element?.contains(document.activeElement) === true) props.keyboard.keep(id)
          })
          return (
            <TaskCardView
              ref={(node) => (element = node)}
              task={shown()}
              people={(ids) => ids.map((user) => ({ name: data().memberNames().get(user) ?? "?" }))}
              labelNames={(ids) => ids.flatMap((label) => data().labelNames().get(label) ?? [])}
              active={isTabStop(id)}
              selected={isSelected(id)}
              selecting={selecting()}
              open={isOpen(props.keyOf(shown()))}
              name={props.projectName === undefined ? undefined : (shown().ref ?? undefined)}
              context={props.projectName?.(shown())}
              carried={isCarried(id)}
              editable={props.editable}
              menuOpen={hasMenu(id)}
              onMenu={(anchor, fromKeyboard) => openMenuAt?.(anchor, fromKeyboard)}
              onMenuOpen={() => prefetchMenu(id)}
              onOpen={(event) => {
                if (drag().consumedClick()) return
                // Ctrl/⌘+click adds a card to the selection, Shift+click the run from the last one
                // picked; a plain click opens the task.
                if (props.editable && (event.ctrlKey || event.metaKey))
                  selection().toggle(id, !isSelected(id))
                else if (props.editable && event.shiftKey) selection().selectRun(id)
                else props.onOpen(shown())
              }}
              onFocus={() => selection().setActive(id)}
              onTitleKey={(event) => props.keyboard.titleKey(event, id)}
              onSelectedChange={(on) => selection().toggle(id, on)}
              onPress={(event, item) => drag().press(event, id, item, false)}
              onGripKey={(event) => {
                if (drag().gripKey(event, id)) {
                  event.preventDefault()
                  event.stopPropagation()
                }
              }}
              onGripBlur={() => drag().blur()}
            />
          )
        }}
      </Show>
    )
  }

  return (
    <ContextMenu
      class="flex min-h-0 flex-1 flex-col short:flex-none"
      entries={menuEntries()}
      accepts={(target) => {
        const id = target.closest<HTMLElement>("[data-task-id]")?.dataset["taskId"]
        if (id === undefined) return false
        // The menu keeps the card it opened for until it closes.
        if (!menuOpen()) setMenuFor(id)
        return true
      }}
      label={t`Actions for ${data().taskName(menuFor() ?? "")}`}
      onOpenChange={(open) => {
        setMenuOpen(open)
        // The menu hands focus back to the "…" it opened from, which may have been drawn again.
        if (open) return
        const then = afterMenu
        afterMenu = undefined
        if (then !== undefined) return then()
        const id = menuFor()
        if (id !== undefined) props.keyboard.keep(id)
      }}
      opener={(openAt) => (openMenuAt = openAt)}
    >
      <Board
        ref={(element) => selection().setBoard(element)}
        label={t`Tasks by column`}
        strip
        class={cx(
          // A short window: as tall as the main area shows, so a column fills it once scrolled to.
          "min-h-0 flex-1 px-4 py-4 md:px-8 lg:px-10 short:h-(--board-short) short:flex-none short:py-1",
          props.dim && "opacity-60",
        )}
      >
        {/* Keyed by id: a column keeps its element (and the focus in it) when the board changes. */}
        <For
          each={data()
            .columns()
            .map((column) => column.id)}
        >
          {(columnId, index) => {
            const column = () => data().column(columnId) as BoardColumn
            return (
              <ColumnView
                column={column()}
                ids={data().lanes()[columnId] ?? []}
                withContext={props.projectName !== undefined}
                note={props.columnNote?.(column())}
                keep={selection().tabStop()}
                collapsed={selection().collapsed().has(columnId)}
                onCollapsedChange={(value) => selection().setCollapsed(columnId, value)}
                entries={[
                  ...(props.columnMenu === undefined
                    ? []
                    : [...props.columnMenu(column(), index()), { type: "separator" as const }]),
                  ...actionEntries([
                    [
                      {
                        id: "collapse",
                        label: t`Collapse`,
                        run: () => selection().setCollapsed(columnId, true),
                      },
                    ],
                    columnActions(column()),
                  ]),
                ]}
                onMenuOpenChange={(open) => open && setColumnMenuOpened(true)}
                editable={props.writable && props.onQuickAdd !== undefined}
                online={props.online}
                filtered={data().filtered()}
                drag={drag()}
                exposeReveal={(reveal) => selection().reveals.set(columnId, reveal)}
                quickAddRef={(element) => selection().quickAdds.set(columnId, element)}
                onQuickAddEscape={() => props.keyboard.quickAddEscape()}
                onQuickAdd={(title) => props.onQuickAdd?.(title, columnId) ?? Promise.resolve()}
                loadingMore={data().loading().has(columnId)}
                onLoadMore={() => void data().loadNext(columnId)}
                card={card}
              />
            )
          }}
        </For>
        <Show when={props.onNewColumn}>
          <button
            type="button"
            class="flex h-10 w-64 shrink-0 items-center gap-2 rounded-lg border border-dashed border-line px-3 text-sm font-medium text-fg-subtle hover:bg-tint hover:text-fg pointer-coarse:min-h-11"
            onClick={() => props.onNewColumn?.()}
          >
            <Plus size={16} aria-hidden="true" />
            {t`Add column`}
          </button>
        </Show>
      </Board>
    </ContextMenu>
  )
}
