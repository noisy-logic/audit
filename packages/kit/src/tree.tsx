import { DragDropProvider, PointerSensor, useDraggable, useDroppable } from "@dnd-kit/solid"
import ChevronRight from "lucide-solid/icons/chevron-right"
import { createMemo, createSignal, For, Index, Show, type JSX } from "solid-js"
import type { Icon } from "./button.tsx"
import { cx, navRow } from "./recipes.ts"
import { useStrings } from "./strings.tsx"

export type TreeNode = {
  id: string
  label: string
  icon?: Icon
  /** Present (even empty) on folders. */
  children?: ReadonlyArray<TreeNode>
  /** Count or badge at the end of the row. */
  end?: JSX.Element
}

/** Where a node goes: under `parent` (`null` at the top) at `index` among its new siblings. */
export type TreeMove = { id: string; parent: string | null; index: number }

export type TreeProps = {
  label: string
  nodes: ReadonlyArray<TreeNode>
  expanded: ReadonlySet<string>
  onExpandedChange: (expanded: Set<string>) => void
  selected?: string
  /** Enter, a click or a tap on a row. */
  onSelect?: (id: string) => void
  /** Enables dragging rows, and Alt+arrows to move the focused one. */
  onMove?: (move: TreeMove) => void
  class?: string
}

type Row = {
  node: TreeNode
  level: number
  parent: string | null
  index: number
  size: number
  /** Whether each ancestor level continues below this row (draws the guides). */
  ancestors: ReadonlyArray<string>
}

const INDENT = 28

/**
 * A tree (WAI-ARIA tree view): ↑/↓ move, → opens a folder or enters it, ← closes it or goes to the
 * parent, Home/End jump, Enter selects, typing a letter jumps to the next row starting with it.
 * With `onMove`, rows can be dragged onto a folder (into it) or a row (after it), and Alt+↑/↓
 * moves the focused row among its siblings, Alt+← out of its folder, Alt+→ into the folder above.
 * Sub-rows are indented 28 px with a 1 px guide 19 px from the edge, like the sidebar.
 */
export const Tree = (props: TreeProps) => {
  const strings = useStrings()
  const [focused, setFocused] = createSignal<string>()
  const [announcement, setAnnouncement] = createSignal("")
  const elements = new Map<string, HTMLElement>()

  const rows = createMemo(() => {
    const out: Array<Row> = []
    const walk = (
      nodes: ReadonlyArray<TreeNode>,
      level: number,
      parent: string | null,
      ancestors: ReadonlyArray<string>,
    ) => {
      nodes.forEach((node, index) => {
        out.push({ node, level, parent, index, size: nodes.length, ancestors })
        if (node.children && props.expanded.has(node.id))
          walk(node.children, level + 1, node.id, [...ancestors, node.id])
      })
    }
    walk(props.nodes, 1, null, [])
    return out
  })

  const byId = createMemo(() => new Map(rows().map((row) => [row.node.id, row])))
  const current = () => focused() ?? props.selected ?? rows()[0]?.node.id

  const focus = (id: string | undefined) => {
    if (id === undefined) return
    setFocused(id)
    elements.get(id)?.focus()
  }

  const setExpanded = (id: string, open: boolean) => {
    const next = new Set(props.expanded)
    if (open) next.add(id)
    else next.delete(id)
    props.onExpandedChange(next)
  }

  const isInside = (id: string, ancestor: string): boolean => {
    const row = byId().get(id)
    if (row === undefined || row.parent === null) return false
    return row.parent === ancestor || isInside(row.parent, ancestor)
  }

  const move = (id: string, parent: string | null, index: number, targetLabel: string) => {
    if (parent === id || (parent !== null && isInside(parent, id))) return
    props.onMove?.({ id, parent, index })
    setAnnouncement(strings.moved(byId().get(id)?.node.label ?? "", targetLabel))
    queueMicrotask(() => focus(id))
  }

  const parentLabel = (parent: string | null) =>
    parent === null ? props.label : (byId().get(parent)?.node.label ?? props.label)

  const onKeyDown = (event: KeyboardEvent, row: Row) => {
    const list = rows()
    const at = list.findIndex((candidate) => candidate.node.id === row.node.id)
    const folder = row.node.children !== undefined
    const open = props.expanded.has(row.node.id)
    if (event.altKey && props.onMove) {
      if (event.key === "ArrowUp" && row.index > 0)
        move(row.node.id, row.parent, row.index - 1, parentLabel(row.parent))
      else if (event.key === "ArrowDown" && row.index < row.size - 1)
        move(row.node.id, row.parent, row.index + 1, parentLabel(row.parent))
      else if (event.key === "ArrowLeft" && row.parent !== null) {
        const parent = byId().get(row.parent)
        if (parent) move(row.node.id, parent.parent, parent.index + 1, parentLabel(parent.parent))
      } else if (event.key === "ArrowRight") {
        const above = list
          .slice(0, at)
          .reverse()
          .find((candidate) => candidate.parent === row.parent)
        if (above?.node.children !== undefined) {
          setExpanded(above.node.id, true)
          move(row.node.id, above.node.id, above.node.children.length, above.node.label)
        }
      } else return
      event.preventDefault()
      return
    }
    switch (event.key) {
      case "ArrowDown":
        focus(list[at + 1]?.node.id)
        break
      case "ArrowUp":
        focus(list[at - 1]?.node.id)
        break
      case "ArrowRight":
        if (folder && !open) setExpanded(row.node.id, true)
        else if (folder)
          focus(list[at + 1]?.parent === row.node.id ? list[at + 1]?.node.id : undefined)
        break
      case "ArrowLeft":
        if (folder && open) setExpanded(row.node.id, false)
        else focus(row.parent ?? undefined)
        break
      case "Home":
        focus(list[0]?.node.id)
        break
      case "End":
        focus(list.at(-1)?.node.id)
        break
      case "Enter":
      case " ":
        props.onSelect?.(row.node.id)
        if (folder && event.key === "Enter") setExpanded(row.node.id, !open)
        break
      default: {
        if (event.key.length !== 1 || event.ctrlKey || event.metaKey) return
        const key = event.key.toLowerCase()
        const after = [...list.slice(at + 1), ...list.slice(0, at)]
        focus(
          after.find((candidate) => candidate.node.label.toLowerCase().startsWith(key))?.node.id,
        )
      }
    }
    event.preventDefault()
  }

  const TreeRow = (rowProps: { id: string }) => {
    // Looked up by id, so a row keeps its element (and focus) while the rows around it change.
    const row = () => byId().get(rowProps.id) as Row
    const draggable = useDraggable({
      get id() {
        return row().node.id
      },
      get disabled() {
        return props.onMove === undefined
      },
    })
    const droppable = useDroppable({
      get id() {
        return row().node.id
      },
      get disabled() {
        return props.onMove === undefined
      },
    })
    const folder = () => row().node.children !== undefined
    const open = () => props.expanded.has(row().node.id)
    return (
      <li
        ref={(element) => {
          elements.set(row().node.id, element)
          draggable.ref(element)
          droppable.ref(element)
        }}
        role="treeitem"
        aria-level={row().level}
        aria-setsize={row().size}
        aria-posinset={row().index + 1}
        aria-expanded={folder() ? open() : undefined}
        aria-selected={props.selected === row().node.id}
        tabIndex={current() === row().node.id ? 0 : -1}
        data-active={props.selected === row().node.id || undefined}
        class={cx(
          navRow,
          "relative cursor-default select-none",
          draggable.isDragSource() && "opacity-50",
          droppable.isDropTarget() &&
            !draggable.isDragSource() &&
            "bg-tint ring-2 ring-inset ring-focus",
        )}
        style={{ "padding-inline-start": `${12 + (row().level - 1) * INDENT}px` }}
        onFocus={() => setFocused(row().node.id)}
        onKeyDown={(event) => onKeyDown(event, row())}
        onClick={() => {
          props.onSelect?.(row().node.id)
          if (folder()) setExpanded(row().node.id, !open())
        }}
      >
        <Index each={row().ancestors}>
          {(_, level) => (
            <span
              class="absolute inset-y-0 w-px bg-line"
              style={{ left: `${19 + level * INDENT}px` }}
              aria-hidden="true"
            />
          )}
        </Index>
        <Show when={folder()} fallback={row().node.icon ? null : <span class="size-4 shrink-0" />}>
          <ChevronRight
            size={16}
            aria-hidden="true"
            class={cx("-ms-1 shrink-0 opacity-40", open() && "rotate-90")}
          />
        </Show>
        <Show when={row().node.icon}>
          {(icon) => {
            const Glyph = icon()
            return <Glyph size={16} aria-hidden="true" class="shrink-0 text-fg-subtle" />
          }}
        </Show>
        <span class="min-w-0 flex-1 truncate">{row().node.label}</span>
        {row().node.end}
      </li>
    )
  }

  return (
    <DragDropProvider
      sensors={[PointerSensor]}
      onDragEnd={(event) => {
        const source = event.operation.source?.id
        const target = event.operation.target?.id
        if (event.canceled || source === undefined || target === undefined || source === target)
          return
        const row = byId().get(String(target))
        if (row === undefined) return
        if (row.node.children !== undefined) {
          setExpanded(row.node.id, true)
          move(String(source), row.node.id, row.node.children.length, row.node.label)
        } else move(String(source), row.parent, row.index + 1, parentLabel(row.parent))
      }}
    >
      <ul role="tree" aria-label={props.label} class={cx("flex flex-col gap-px", props.class)}>
        <For each={rows().map((row) => row.node.id)}>{(id) => <TreeRow id={id} />}</For>
      </ul>
      <p class="sr-only" aria-live="polite">
        {announcement()}
      </p>
    </DragDropProvider>
  )
}
