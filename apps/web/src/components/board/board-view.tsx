import { useLingui } from "@lingui/react/macro"
import {
  closestCorners,
  pointerWithin,
  type CollisionDetection,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type Active,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  type KeyboardCoordinateGetter,
} from "@dnd-kit/core"
import { arrayMove, sortableKeyboardCoordinates } from "@dnd-kit/sortable"
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react"
import type { Member } from "@audit/domain/identity/schema"
import type { Label } from "@audit/domain/projects/schema"
import type {
  BoardView as BoardViewModel,
  TaskCard as TaskCardModel,
} from "@audit/domain/tasks/schema"
import {
  cardDomId,
  cardStep,
  columnFromDrop,
  dropPosition,
  findTask,
  isColumnDrop,
  keyboardTarget,
  lanesOf,
  locate,
  moveInLanes,
  planMove,
  type Lanes,
  type MoveRequest,
} from "@audit/web-core/board/model"
import type { MoveColumn } from "../actions/types.ts"
import type { NewTaskInput } from "@audit/web-core/board/mutations"
import { BoardColumn } from "./board-column.tsx"
import { TaskCardBody, focusCardTitle } from "./task-card.tsx"
import { useCollapsedColumns } from "./hooks.ts"
import { useScrollFade } from "../use-scroll-fade.ts"

const NO_IDS: ReadonlyArray<string> = []

/**
 * The droppable under the pointer first, so a drop in the empty middle of a column lands there;
 * nearest corners otherwise (keyboard drags, the pointer between columns).
 */
const detectCollision: CollisionDetection = (args) => {
  const hits = pointerWithin(args)
  return hits.length > 0 ? hits : closestCorners(args)
}

/** Handlers must keep their identity across renders: columns and cards are memoised on them. */
export interface BoardViewProps {
  readonly view: BoardViewModel
  readonly labels: ReadonlyMap<string, Label>
  readonly members: ReadonlyMap<string, Member>
  readonly selected: ReadonlySet<string>
  readonly reduced: boolean
  /** The focused card, which a long (virtual) column keeps in view. */
  readonly focusedId?: string | null
  /** Shows each column's quick-add field; off for people who cannot create tasks. */
  readonly canAdd?: boolean
  readonly onToggle: (taskId: string) => void
  readonly onOpen: (card: TaskCardModel) => void
  readonly onFocus: (taskId: string) => void
  readonly onMove: (request: MoveRequest) => void
  readonly onQuickAdd: (task: NewTaskInput) => void
  /** Loads the next page of a column that has more cards than it shows. */
  readonly onLoadMore: (columnId: string) => void
  /** The column whose next page is loading, if any. */
  readonly loadingColumnId: string | null
}

export function BoardView({
  view,
  labels,
  members,
  selected,
  reduced,
  canAdd = true,
  focusedId = null,
  onToggle,
  onOpen,
  onFocus,
  onMove,
  onQuickAdd,
  onLoadMore,
  loadingColumnId,
}: BoardViewProps) {
  const { t } = useLingui()
  const lanes = useMemo(() => lanesOf(view), [view])
  // The lanes as drawn (the drag preview, else the board) for the keyboard sensor, which reads
  // them between renders; set by the effect below once the preview exists.
  const drawnRef = useRef<Lanes>(lanes)
  // Each arrow press moves exactly one step: Left/Right to the next column, Up/Down within it.
  const coordinateGetter = useCallback<KeyboardCoordinateGetter>((event, args) => {
    const { context } = args
    if (context.active === null) return sortableKeyboardCoordinates(event, args)
    const keep = keyboardTarget(
      drawnRef.current,
      String(context.active.id),
      event.code === "ArrowLeft" || event.code === "ArrowRight",
    )
    const containers = context.droppableContainers
    const scoped = {
      getEnabled: () => containers.getEnabled().filter((entry) => keep(entry.id)),
      get: (id: Parameters<typeof containers.get>[0]) => containers.get(id),
    } as unknown as typeof containers
    return sortableKeyboardCoordinates(event, {
      ...args,
      context: { ...context, droppableContainers: scoped },
    })
  }, [])
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter }),
  )
  const tasksById = useMemo(
    () =>
      new Map<string, TaskCardModel>(
        view.columns.flatMap((column) => column.tasks).map((task) => [task.id, task]),
      ),
    [view],
  )

  const [preview, setPreview] = useState<Lanes | null>(null)
  const [activeId, setActiveId] = useState<string | null>(null)
  const previewRef = useRef<Lanes | null>(null)
  const originRef = useRef<{ readonly column: string; readonly index: number } | null>(null)
  const current = preview ?? lanes
  useEffect(() => {
    drawnRef.current = current
  }, [current])

  const updatePreview = (next: Lanes | null) => {
    previewRef.current = next
    setPreview(next)
  }

  const columnName = (columnId: string | undefined) =>
    view.columns.find((column) => column.id === columnId)?.name ?? ""
  const keyOf = (active: Active) => tasksById.get(String(active.id))?.key ?? ""
  // The column the card is drawn in now (the drag preview), and where the last drop put it: the
  // announcements run after the drag handlers, so they must not read the lanes from before it.
  const droppedRef = useRef<string | undefined>(undefined)
  // The card whose grip takes focus once it is drawn in its new place after a drop.
  const refocusRef = useRef<{ readonly id: string; readonly column: string } | null>(null)
  useEffect(() => {
    const target = refocusRef.current
    // Wait until the view has the card in the column it was dropped in (the optimistic move).
    if (target === null || preview !== null || locate(lanes, target.id) !== target.column) return
    const id = target.id
    const grip = document.getElementById(cardDomId(id))?.querySelector<HTMLElement>("[data-grip]")
    if (grip === null || grip === undefined) return
    refocusRef.current = null
    grip.focus()
  })
  const columnOfActive = (active: Active) => locate(previewRef.current ?? lanes, String(active.id))
  // The column and place a step lands on, so every step says something new, also within a column.
  const overText = (active: Active, overId: string) => {
    const place = dropPosition(previewRef.current ?? lanes, String(active.id), overId)
    const column = columnName(place.column)
    return t`${keyOf(active)} is over ${column}, position ${place.position} of ${place.total}.`
  }

  const announcements = {
    onDragStart: ({ active }: DragStartEvent) =>
      t`Picked up ${keyOf(active)} in ${columnName(columnOfActive(active))}.`,
    onDragOver: ({ active, over }: DragOverEvent) =>
      over === null
        ? t`${keyOf(active)} is no longer over a column.`
        : overText(active, String(over.id)),
    onDragEnd: ({ active, over }: DragEndEvent) =>
      over === null || droppedRef.current === undefined
        ? t`${keyOf(active)} was dropped without moving.`
        : t`${keyOf(active)} was dropped in ${columnName(droppedRef.current)}.`,
    onDragCancel: ({ active }: { readonly active: Active }) =>
      t`Moving ${keyOf(active)} was cancelled.`,
  }

  const onDragStart = ({ active }: DragStartEvent) => {
    const id = String(active.id)
    const column = locate(lanes, id)
    if (column !== undefined) {
      originRef.current = { column, index: (lanes[column] ?? []).indexOf(id) }
    }
    setActiveId(id)
  }

  const onDragOver = ({ active, over }: DragOverEvent) => {
    if (over === null) return
    const base = previewRef.current ?? lanes
    const id = String(active.id)
    const from = locate(base, id)
    const overColumn = isColumnDrop(over.id)
      ? columnFromDrop(over.id)
      : locate(base, String(over.id))
    if (from === undefined || overColumn === undefined || from === overColumn) return
    const overTask = isColumnDrop(over.id) ? null : String(over.id)
    updatePreview(moveInLanes(base, id, overColumn, overTask))
  }

  const reset = () => {
    setActiveId(null)
    originRef.current = null
    updatePreview(null)
  }

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    const id = String(active.id)
    const base = previewRef.current ?? lanes
    const column = locate(base, id)
    const origin = originRef.current
    let final = base
    if (column !== undefined && over !== null && !isColumnDrop(over.id)) {
      const overId = String(over.id)
      const list = base[column] ?? []
      if (overId !== id && list.includes(overId)) {
        final = { ...base, [column]: arrayMove([...list], list.indexOf(id), list.indexOf(overId)) }
      }
    }
    reset()
    droppedRef.current = over === null ? undefined : column
    refocusRef.current = column === undefined ? null : { id, column }
    if (column === undefined) return
    const index = (final[column] ?? []).indexOf(id)
    if (origin !== null && origin.column === column && origin.index === index) return
    const request = planMove(view, final, id, column)
    if (request !== undefined) onMove(request)
  }

  const activeTask = activeId === null ? undefined : findTask(view, activeId)
  const moveColumns: ReadonlyArray<MoveColumn> = useMemo(
    () => view.columns.map((column) => ({ id: column.id, name: column.name })),
    [view.columns],
  )
  const [collapsed, setCollapsed] = useCollapsedColumns(view.boardId)
  const onCollapsedChange = useCallback(
    (columnId: string, next: boolean) => setCollapsed(columnId, next),
    [setCollapsed],
  )

  // Columns cut off at either edge fade there, so a cut column reads as "scroll for more".
  const [fadeRef, fadeClass] = useScrollFade()

  // The cards are one tab stop: the focused card, else the first one shown. Arrows move between
  // cards and columns; Tab goes on to that card's own controls.
  const shown = view.columns.filter((column) => !collapsed.has(column.id))
  const tabbableId =
    focusedId !== null && shown.some((column) => current[column.id]?.includes(focusedId))
      ? focusedId
      : (shown.map((column) => current[column.id]?.[0]).find((id) => id !== undefined) ?? null)
  const onCardKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (activeId !== null || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
      return
    }
    const target = event.target as HTMLElement
    if (!target.hasAttribute("data-card-title")) return
    const id = target.closest("[data-card-id]")?.getAttribute("data-card-id")
    if (id === null || id === undefined) return
    const next = cardStep(current, collapsed, id, event.key)
    if (next === undefined) return
    event.preventDefault()
    onFocus(next)
    focusCardTitle(next)
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={detectCollision}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragEnd={onDragEnd}
      onDragCancel={reset}
      accessibility={{
        // dnd-kit would focus the grip the drag started from, which is gone once the card moved
        // columns; the effect above focuses the card in its new place instead.
        restoreFocus: false,
        announcements,
        screenReaderInstructions: {
          draggable: t`To move a task, press space or enter, use the arrow keys to choose a position, then press space or enter to drop. Press escape to cancel.`,
        },
      }}
    >
      {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- arrow keys from a card title move between cards */}
      <div
        ref={fadeRef}
        className={`flex min-h-0 flex-1 items-stretch gap-2 overflow-x-auto pb-2 ${fadeClass}`}
        onKeyDown={onCardKeyDown}
      >
        {view.columns.map((column) => (
          <BoardColumn
            key={column.id}
            column={column}
            columns={moveColumns}
            laneIds={current[column.id] ?? NO_IDS}
            tasksById={tasksById}
            labels={labels}
            members={members}
            selected={selected}
            reduced={reduced}
            collapsed={collapsed.has(column.id)}
            focusedId={focusedId}
            tabbableId={tabbableId}
            onCollapsedChange={onCollapsedChange}
            onFocus={onFocus}
            onToggle={onToggle}
            onOpen={onOpen}
            onQuickAdd={canAdd ? onQuickAdd : undefined}
            loadingMore={loadingColumnId === column.id}
            onLoadMore={onLoadMore}
          />
        ))}
      </div>
      <DragOverlay dropAnimation={reduced ? null : undefined}>
        {activeTask === undefined ? null : (
          <TaskCardBody
            card={activeTask}
            labels={labels}
            members={members}
            selected={selected.has(activeTask.id)}
            selecting={selected.size > 0}
            onToggle={onToggle}
            onOpen={onOpen}
          />
        )}
      </DragOverlay>
    </DndContext>
  )
}
