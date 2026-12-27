import type { ColumnId, TaskId } from "@audit/domain/ids"
import type { TaskCard } from "@audit/domain/tasks/schema"
import { Board } from "@audit/kit/board"
import { ContextMenu, type MenuEntry } from "@audit/kit/menu"
import { cx } from "@audit/kit/recipes.ts"
import { entityActions } from "@audit/web-core/actions/entity"
import { taskNumber } from "@audit/web-core/board/model"
import { taskHref } from "@audit/web-core/entity-links"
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
import type { BoardDialogs } from "./board-dialogs.tsx"
import type { BoardKeyboard } from "./board-keyboard.ts"
import type { BoardReorder } from "./board-reorder.ts"
import type { BoardSearch, UpdateSearch } from "./board-search.ts"
import type { BoardSelection } from "./board-selection.ts"
import { TaskCardView } from "./task-card.tsx"

/**
 * The columns side by side, each with its cards, menu and quick add, then "Add column". A card
 * opens its task on click, selects with Ctrl/⌘ or Shift, and carries the task's menu.
 */
export const BoardGrid = (props: {
  search: BoardSearch
  update: UpdateSearch
  data: BoardData
  selection: BoardSelection
  reorder: BoardReorder
  keyboard: BoardKeyboard
  dialogs: BoardDialogs
  editable: boolean
  /** May write, online or not: the quick add fields stay, holding what is typed offline. */
  writable: boolean
  online: boolean
  manageable: boolean
}) => {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const data = () => props.data
  const selection = () => props.selection
  const drag = () => props.reorder.drag

  const [menuTick, setMenuTick] = createSignal(0)
  const prefetchMenu = (id: string) =>
    void queryClient
      .prefetchQuery(taskDetailQuery(id as TaskId))
      .then(() => setMenuTick((tick) => tick + 1))
  const openTask = (key: string) =>
    props.update({ task: Number(taskNumber(key)), comment: undefined })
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
            if (href === taskHref(task.projectKey, taskNumber(task.key)))
              afterMenu = () => openTask(task.key)
            else void navigate({ href })
          },
        },
        // No `columns`: "Move to" is the board's own (below), which moves at once, says so and
        // keeps focus on the card.
        { kind: "task", task },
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
          props.reorder.menu(id),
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
  const isOpen = createSelector(() => props.search.task)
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
              open={isOpen(Number(taskNumber(shown().key)))}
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
                else openTask(shown().key)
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
      label={t`Actions for ${data().taskKey(menuFor() ?? "")}`}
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
          data().view.isPlaceholderData && "opacity-60",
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
                keep={selection().tabStop()}
                collapsed={selection().collapsed().has(columnId)}
                onCollapsedChange={(value) => selection().setCollapsed(columnId, value)}
                entries={[
                  ...(props.manageable
                    ? [
                        ...props.dialogs.columnMenu(column(), index()),
                        { type: "separator" as const },
                      ]
                    : []),
                  { label: t`Collapse`, onSelect: () => selection().setCollapsed(columnId, true) },
                ]}
                editable={props.writable}
                online={props.online}
                filtered={data().filtered()}
                drag={drag()}
                exposeReveal={(reveal) => selection().reveals.set(columnId, reveal)}
                quickAddRef={(element) => selection().quickAdds.set(columnId, element)}
                onQuickAddEscape={() => props.keyboard.quickAddEscape()}
                onQuickAdd={(title) =>
                  data()
                    .create({ title, columnId: columnId as ColumnId })
                    .then(props.dialogs.showAdded)
                }
                loadingMore={data().loading().has(columnId)}
                onLoadMore={() => void data().loadNext(columnId)}
                card={card}
              />
            )
          }}
        </For>
        <Show when={props.manageable}>
          <button
            type="button"
            class="flex h-10 w-64 shrink-0 items-center gap-2 rounded-lg border border-dashed border-line px-3 text-sm font-medium text-fg-subtle hover:bg-tint hover:text-fg pointer-coarse:min-h-11"
            onClick={() => props.dialogs.newColumn()}
          >
            <Plus size={16} aria-hidden="true" />
            {t`Add column`}
          </button>
        </Show>
      </Board>
    </ContextMenu>
  )
}
