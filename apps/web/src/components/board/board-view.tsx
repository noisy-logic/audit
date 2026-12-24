import { useLingui } from "@lingui/react/macro"
import {
  closestCorners,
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
} from "@dnd-kit/core"
import { arrayMove, sortableKeyboardCoordinates } from "@dnd-kit/sortable"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { Member } from "@audit/domain/identity/schema"
import type { Label } from "@audit/domain/projects/schema"
import type {
  BoardView as BoardViewModel,
  TaskCard as TaskCardModel,
} from "@audit/domain/tasks/schema"
import {
  cardDomId,
  columnFromDrop,
  findTask,
  isColumnDrop,
  lanesOf,
  locate,
  moveInLanes,
  planMove,
  type Lanes,
  type MoveRequest,
} from "./board-model.ts"
import type { MoveColumn } from "../actions/types.ts"
import type { NewTaskInput } from "./board-mutations.ts"
import { BoardColumn } from "./board-column.tsx"
import { TaskCardBody } from "./task-card.tsx"
import { useCollapsedColumns } from "./hooks.ts"

const NO_IDS: ReadonlyArray<string> = []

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
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  const lanes = useMemo(() => lanesOf(view), [view])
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

  const announcements = {
    onDragStart: ({ active }: DragStartEvent) =>
      t`Picked up ${keyOf(active)} in ${columnName(columnOfActive(active))}.`,
    onDragOver: ({ active, over }: DragOverEvent) =>
      over === null
        ? t`${keyOf(active)} is no longer over a column.`
        : t`${keyOf(active)} is over ${columnName(columnOfActive(active))}.`,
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

  const scrollerRef = useRef<HTMLDivElement>(null)
  const [moreEnd, setMoreEnd] = useState(false)
  useEffect(() => {
    const el = scrollerRef.current
    if (el === null) return
    const measure = () => setMoreEnd(el.scrollLeft + el.clientWidth < el.scrollWidth - 4)
    measure()
    el.addEventListener("scroll", measure, { passive: true })
    const resizes = new ResizeObserver(measure)
    resizes.observe(el)
    const columns = new MutationObserver(measure)
    columns.observe(el, { childList: true })
    return () => {
      el.removeEventListener("scroll", measure)
      resizes.disconnect()
      columns.disconnect()
    }
  }, [])

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCorners}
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
      <div
        ref={scrollerRef}
        className={
          moreEnd
            ? "flex min-h-0 flex-1 items-stretch gap-2 overflow-x-auto pb-2 [mask-image:linear-gradient(to_left,transparent,black_2.5rem)] motion-reduce:[mask-image:none]"
            : "flex min-h-0 flex-1 items-stretch gap-2 overflow-x-auto pb-2"
        }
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
