import { useLingui } from "@lingui/react/macro"
import { memo, useEffect, useRef } from "react"
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual"
import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable"
import { useDroppable } from "@dnd-kit/core"
import { ChevronsLeftRight, ChevronsRightLeft } from "lucide-react"
import type { Member } from "@audit/domain/identity/schema"
import type { Label } from "@audit/domain/projects/schema"
import type { BoardView, TaskCard as TaskCardModel } from "@audit/domain/tasks/schema"
import { Button } from "@audit/ui/button.tsx"
import type { MoveColumn } from "../actions/types.ts"
import { columnDropId } from "@audit/web-core/board/model"
import type { NewTaskInput } from "@audit/web-core/board/mutations"
import { focusCardTitle, SortableTaskCard, type CardHandlers } from "./task-card.tsx"

type BoardColumnModel = BoardView["columns"][number]

/** Columns longer than this render only the cards in view. */
const VIRTUAL_FROM = 80
/** A typical card's height with its gap, before it is measured. */
const CARD_ESTIMATE = 100

export interface BoardColumnProps extends CardHandlers {
  readonly column: BoardColumnModel
  readonly columns: ReadonlyArray<MoveColumn>
  /** The column's card ids in display order (the drag preview's, while dragging). */
  readonly laneIds: ReadonlyArray<string>
  readonly tasksById: ReadonlyMap<string, TaskCardModel>
  readonly labels: ReadonlyMap<string, Label>
  readonly members: ReadonlyMap<string, Member>
  readonly selected: ReadonlySet<string>
  readonly reduced: boolean
  readonly collapsed: boolean
  /** The card that has focus or was last stepped to; a long column scrolls it into view. */
  readonly focusedId: string | null
  /** The card that holds the board's one tab stop. */
  readonly tabbableId: string | null
  readonly onCollapsedChange: (columnId: string, collapsed: boolean) => void
  readonly onFocus: (taskId: string) => void
  /** Omitted for people who cannot create tasks. */
  readonly onQuickAdd: ((task: NewTaskInput) => void) | undefined
  readonly loadingMore: boolean
  readonly onLoadMore: (columnId: string) => void
}

/**
 * A board column: a recessed lane that fills the board's height and scrolls its cards inside.
 * Collapsed, it is a narrow strip with the name and count that still takes dropped cards.
 */
export const BoardColumn = memo(function BoardColumn({
  column,
  columns,
  laneIds,
  tasksById,
  labels,
  members,
  selected,
  reduced,
  collapsed,
  focusedId,
  tabbableId,
  onCollapsedChange,
  onFocus,
  onQuickAdd,
  onToggle,
  onOpen,
  loadingMore,
  onLoadMore,
}: BoardColumnProps) {
  const { t } = useLingui()
  // Every matching card, loaded or not; a drag preview moves one card in or out.
  const count = column.taskCount + laneIds.length - column.tasks.length
  const { setNodeRef, isOver } = useDroppable({
    id: columnDropId(column.id),
    data: { type: "column", columnId: column.id },
  })
  const over = column.wipLimit !== null && count > column.wipLimit

  // Long columns render only the cards in view (plus a few), so 400 cards stay smooth to drag.
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const virtual = !collapsed && laneIds.length > VIRTUAL_FROM
  // oxlint-disable-next-line react/incompatible-library -- TanStack Virtual returns memo-unsafe functions
  const virtualizer = useVirtualizer({
    count: virtual ? laneIds.length : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => CARD_ESTIMATE,
    overscan: 6,
    getItemKey: (index) => laneIds[index] ?? index,
    // The board's one tab stop stays rendered when it is scrolled out of view, so Tab still
    // reaches the cards.
    rangeExtractor: (range) => {
      const shown = defaultRangeExtractor(range)
      const stop = tabbableId === null ? -1 : laneIds.indexOf(tabbableId)
      if (stop < 0 || shown.includes(stop)) return shown
      return [...shown, stop].sort((a, b) => a - b)
    },
  })
  // Scrolls when focus moves to another card of this column (a keyboard step, or a card moved in),
  // never because cards above the focused one came or went: that would yank the reader's scroll.
  const shownFocus = useRef<string | null>(null)
  useEffect(() => {
    if (focusedId === shownFocus.current) return
    const index = focusedId === null ? -1 : laneIds.indexOf(focusedId)
    if (focusedId !== null && index < 0) return
    shownFocus.current = focusedId
    if (virtual && index >= 0) virtualizer.scrollToIndex(index, { align: "auto" })
  }, [virtual, focusedId, laneIds, virtualizer])

  // Collapse and Expand are different buttons in the two layouts; the one drawn after a toggle
  // takes focus, so it is not lost with the button that was pressed.
  const toggleRef = useRef<HTMLButtonElement | null>(null)
  const refocus = useRef(false)
  useEffect(() => {
    if (!refocus.current) return
    refocus.current = false
    toggleRef.current?.focus()
  }, [collapsed])
  const setCollapsed = (next: boolean) => {
    refocus.current = toggleRef.current === document.activeElement
    onCollapsedChange(column.id, next)
  }

  const renderCard = (id: string | undefined) => {
    const card = id === undefined ? undefined : tasksById.get(id)
    if (card === undefined) return null
    return (
      <SortableTaskCard
        key={card.id}
        card={card}
        columns={columns}
        columnId={column.id}
        labels={labels}
        members={members}
        selected={selected.has(card.id)}
        selecting={selected.size > 0}
        tabbable={card.id === tabbableId}
        reduced={reduced}
        onFocus={onFocus}
        onToggle={onToggle}
        onOpen={onOpen}
      />
    )
  }
  const countText = column.wipLimit === null ? `${count}` : `${count}/${column.wipLimit}`
  const countLabel =
    column.wipLimit === null
      ? t`${count} tasks`
      : over
        ? t`${count} tasks, over the limit of ${column.wipLimit}`
        : t`${count} tasks, limit ${column.wipLimit}`

  if (collapsed) {
    return (
      <section
        ref={setNodeRef}
        aria-label={column.name}
        className={`flex w-11 shrink-0 flex-col items-center gap-2 rounded-lg border border-hairline bg-recessed py-2 ${isOver ? "ring-2 ring-focus" : ""}`}
      >
        <Button
          ref={toggleRef}
          variant="ghost"
          size="icon-sm"
          aria-label={t`Expand ${column.name}`}
          aria-expanded={false}
          onClick={() => setCollapsed(false)}
        >
          <ChevronsLeftRight aria-hidden="true" />
        </Button>
        <span
          className={`rounded-md px-1 text-xs tabular-nums ${over ? "bg-danger/10 font-medium text-danger" : "text-fg-muted"}`}
          aria-label={countLabel}
        >
          {countText}
        </span>
        <h2 className="min-h-0 truncate text-sm font-semibold text-fg-strong [writing-mode:vertical-rl]">
          {column.name}
        </h2>
      </section>
    )
  }

  return (
    <section
      aria-label={column.name}
      className="flex min-h-0 min-w-[17.5rem] flex-[0_1_17.5rem] md:min-w-60 flex-col rounded-lg border border-hairline bg-recessed"
    >
      <header className="flex h-10 shrink-0 items-center gap-2 ps-3 pe-1.5">
        <h2 className="min-w-0 truncate text-sm font-semibold text-fg-strong">{column.name}</h2>
        <span
          className={`shrink-0 rounded-md px-1.5 text-xs tabular-nums ${over ? "bg-danger/10 font-medium text-danger" : "bg-surface text-fg-muted"}`}
          aria-label={countLabel}
        >
          {countText}
        </span>
        {over ? (
          <span className="truncate text-xs font-medium text-danger">{t`Over WIP limit`}</span>
        ) : null}
        <Button
          ref={toggleRef}
          variant="ghost"
          size="icon-sm"
          className="ms-auto text-fg-muted"
          aria-label={t`Collapse ${column.name}`}
          aria-expanded={true}
          onClick={() => setCollapsed(true)}
        >
          <ChevronsRightLeft aria-hidden="true" />
        </Button>
      </header>
      <div
        ref={(element) => {
          setNodeRef(element)
          scrollRef.current = element
        }}
        className={`mx-1.5 flex min-h-16 flex-1 flex-col gap-1.5 overflow-y-auto overscroll-contain rounded-md p-0.5 ${isOver ? "ring-2 ring-focus" : ""}`}
      >
        {laneIds.length === 0 && column.nextCursor === null ? (
          <p className="px-2 py-6 text-center text-sm text-fg-muted">{t`No tasks`}</p>
        ) : null}
        <SortableContext items={laneIds as string[]} strategy={verticalListSortingStrategy}>
          {virtual ? (
            <div
              className="relative w-full shrink-0"
              style={{ height: virtualizer.getTotalSize() }}
            >
              {virtualizer.getVirtualItems().map((item) => (
                <div
                  key={item.key}
                  data-index={item.index}
                  ref={virtualizer.measureElement}
                  className="absolute inset-x-0 top-0 pb-1.5"
                  style={{ transform: `translateY(${item.start}px)` }}
                >
                  {renderCard(laneIds[item.index])}
                </div>
              ))}
            </div>
          ) : (
            laneIds.map(renderCard)
          )}
        </SortableContext>
        {column.nextCursor === null ? null : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="shrink-0 text-fg-muted"
            disabled={loadingMore}
            onClick={() => onLoadMore(column.id)}
          >
            {loadingMore ? t`Loading…` : t`Load more tasks`}
          </Button>
        )}
      </div>
      {onQuickAdd === undefined ? (
        <div className="h-1.5 shrink-0" />
      ) : (
        <QuickAdd column={column} onAdd={onQuickAdd} />
      )}
    </section>
  )
})

function QuickAdd({
  column,
  onAdd,
}: {
  readonly column: BoardColumnModel
  readonly onAdd: (task: NewTaskInput) => void
}) {
  const { t } = useLingui()
  // Escape gives focus back to where it came from (the card `c` was pressed on), else the
  // column's last card.
  const cameFrom = useRef<HTMLElement | null>(null)
  return (
    <form
      className="shrink-0 p-1.5"
      onSubmit={(event) => {
        event.preventDefault()
        const form = event.currentTarget
        const field = form.elements.namedItem("title")
        const title = field instanceof HTMLInputElement ? field.value.trim() : ""
        if (title.length === 0) return
        onAdd({ title, columnId: column.id })
        form.reset()
      }}
    >
      <input
        id={`quick-add-${column.id}`}
        name="title"
        maxLength={300}
        placeholder={t`+ Add a task`}
        aria-label={t`Add a task to ${column.name}`}
        autoComplete="off"
        className="h-(--control-md) w-full rounded-md border border-transparent bg-transparent px-2 text-base text-fg placeholder:text-fg-muted hover:bg-surface/60 focus:border-control focus:bg-surface focus-visible:outline-2 focus-visible:outline-focus max-md:min-h-11"
        onFocus={(event) => {
          cameFrom.current = event.relatedTarget instanceof HTMLElement ? event.relatedTarget : null
        }}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return
          event.currentTarget.value = ""
          const back = cameFrom.current
          const last = column.tasks.at(-1)
          if (back?.isConnected === true) back.focus()
          else if (last !== undefined) focusCardTitle(last.id)
          else event.currentTarget.blur()
        }}
      />
    </form>
  )
}
