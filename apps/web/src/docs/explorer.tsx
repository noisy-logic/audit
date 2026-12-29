/**
 * The docs explorer, as Obsidian's file tree: folders and docs of one project or of the space,
 * one tab stop with the WAI-ARIA tree keys, a selection that grows with Shift, Alt or Space, drag
 * and drop (several items at once), rename in place, sort, collapse all, reveal and filter as you
 * type. Only the rows in view are drawn, each reading its own state, so thousands of items scroll
 * smoothly. The rules live in `web-core/docs` (`tree`, `explorer-keys`, `explorer-state`).
 */
import { SearchField } from "@audit/kit/field"
import { ContextMenu, type MenuEntry } from "@audit/kit/menu"
import type { EntityId } from "@audit/domain/ids"
import {
  clickSelect,
  EMPTY_SELECTION,
  selectedInOrder,
  treeKey,
  type TreeCommand,
  type TreeSelection,
  type TreeView,
} from "@audit/web-core/docs/explorer-keys"
import {
  collapseAll,
  expandedIn,
  explorerExpanded,
  pruneExpanded,
  revealInExplorer,
  scopeKey,
  setFolderExpanded,
} from "@audit/web-core/docs/explorer-state"
import type { MovePlan } from "@audit/web-core/docs/tree-edits"
import {
  outermost,
  visibleRows,
  type ExplorerItem,
  type ExplorerTree,
  type TreeOrder,
  type TreeRow,
} from "@audit/web-core/docs/tree"
import { createVirtualRows } from "@audit/kit/virtualizer.ts"
import { plural, t } from "@lingui/core/macro"
import {
  createEffect,
  createMemo,
  createSelector,
  createSignal,
  For,
  on,
  onCleanup,
  Show,
  untrack,
  type Accessor,
  type JSX,
} from "solid-js"
import { createTreeDrag } from "./explorer-drag.ts"
import { itemMenuEntries } from "./explorer-menu.ts"
import { ExplorerRow, type RowContext } from "./explorer-row.tsx"
import { ExplorerLoading } from "./explorer-states.tsx"
import { filteredRows, folderNote } from "./explorer-rows.ts"
import { ExplorerToolbar } from "./explorer-toolbar.tsx"
import { MoveDialog } from "./move-dialog.tsx"
import type { DocsScope } from "./scope.ts"

/** How a doc opens: in place of the active one, in a tab of its own, or beside it. */
export type OpenMode = "same" | "new-tab" | "side"

export interface ExplorerProps {
  readonly scope: DocsScope
  /** More ways to create a doc, for the toolbar's "New" menu. */
  readonly newEntries: Accessor<ReadonlyArray<MenuEntry>>
  /** The toolbar's menu opened (see `ExplorerToolbar`). */
  readonly onMoreOpen: () => void
  /** The top level's name in "Move to" (the project or the space). */
  readonly scopeTitle: string
  readonly tree: Accessor<ExplorerTree | undefined>
  readonly failed: Accessor<boolean>
  readonly onRetry: () => void
  readonly activeDocId: Accessor<string | undefined>
  /** A folder the address asks to show (`?folder=`). */
  readonly folder: Accessor<string | undefined>
  readonly order: Accessor<TreeOrder>
  readonly onOrder: (order: TreeOrder) => void
  readonly autoReveal: Accessor<boolean>
  readonly writable: Accessor<boolean>
  readonly open: (id: string, mode: OpenMode) => void
  /** Creates a doc or folder in `parentId` (the open doc's folder when omitted); answers its id. */
  readonly create: (kind: "doc" | "folder", parentId?: EntityId) => Promise<string | undefined>
  readonly rename: (item: ExplorerItem, title: string) => void
  readonly move: (plan: MovePlan) => void
  /** Asks before deleting; `done` runs once they are gone. */
  readonly remove: (items: ReadonlyArray<ExplorerItem>, done: () => void) => void
  /** More entries for the header's menu, after its own (vault import and export). */
  readonly toolEntries?: Accessor<ReadonlyArray<MenuEntry>>
  /** More entries for one item's menu, before Delete (Export). */
  readonly itemEntries?: (item: ExplorerItem) => ReadonlyArray<MenuEntry>
  /** Drawn under the tree, in its scroll (where the projects' docs are, on `/docs`). */
  readonly footer?: JSX.Element
}

const ROW = 34
const ROW_COARSE = 44

export const Explorer = (props: ExplorerProps) => {
  const scope = () => scopeKey(props.scope.projectId)
  const expandedState = (() => {
    const [state, setState] = createSignal(explorerExpanded.get(), { equals: Object.is })
    onCleanup(explorerExpanded.subscribe(() => setState(() => explorerExpanded.get())))
    return state
  })()
  const expanded = createMemo(() => expandedIn(expandedState(), scope()))
  const [filter, setFilter] = createSignal("")
  const [selection, setSelection] = createSignal<TreeSelection>(EMPTY_SELECTION)
  const [renaming, setRenaming] = createSignal<string>()
  const [announcement, setAnnouncement] = createSignal("")
  const coarse = window.matchMedia("(pointer: coarse)")
  const [rowHeight, setRowHeight] = createSignal(coarse.matches ? ROW_COARSE : ROW)
  const onPointerKind = () => setRowHeight(coarse.matches ? ROW_COARSE : ROW)
  coarse.addEventListener("change", onPointerKind)
  onCleanup(() => coarse.removeEventListener("change", onPointerKind))

  const rows = createMemo((): ReadonlyArray<TreeRow> => {
    const tree = props.tree()
    if (tree === undefined) return []
    const query = filter().trim()
    return query === ""
      ? visibleRows(tree, props.order(), expanded())
      : filteredRows(tree, props.order(), query)
  })
  const indexOf = createMemo(
    () => new Map<string, number>(rows().map((row, index) => [row.item.id, index])),
  )
  const view = (): TreeView | undefined => {
    const tree = props.tree()
    return tree === undefined
      ? undefined
      : { tree, order: props.order(), rows: rows(), scope: props.scope.scopeId }
  }

  let scroller: HTMLDivElement | undefined
  const [scrollerEl, setScrollerEl] = createSignal<HTMLDivElement>()
  const virtual = createVirtualRows<HTMLDivElement>({
    get count() {
      return rows().length
    },
    getScrollElement: () => scrollerEl() ?? null,
    estimateSize: () => rowHeight(),
    overscan: 12,
  })
  /** The one row that takes Tab: the focused one, else the open doc, else the first. */
  const tabStop = createMemo(() => {
    const index = indexOf()
    const focus = selection().focus
    if (focus !== null && index.has(focus)) return focus
    const active = props.activeDocId()
    if (active !== undefined && index.has(active)) return active
    return rows()[0]?.item.id
  })
  const isTabStop = createSelector(tabStop)
  const isCurrent = createSelector(props.activeDocId)
  const drag = createTreeDrag({
    view,
    rows,
    indexOf,
    selection,
    scroller: () => scroller,
    enabled: () => props.writable() && filter() === "",
    expand: (id) => setFolderExpanded(scope(), id, true),
    move: (plan, count) => {
      props.move(plan)
      setAnnouncement(plural(count, { one: "Moved # item", other: "Moved # items" }))
    },
  })
  const { drop, dragging } = drag
  const isDropTarget = createSelector(() => drop()?.id)

  const scrollToRow = (id: string) => {
    const index = indexOf().get(id)
    if (index !== undefined) virtual.instance.scrollToIndex(index, { align: "auto" })
  }

  const focusRow = (id: string | null | undefined) => {
    if (id === null || id === undefined) return
    scrollToRow(id)
    const attempt = (left: number) => {
      const element = scroller?.querySelector<HTMLElement>(`[data-row-id="${CSS.escape(id)}"]`)
      if (element !== null && element !== undefined) element.focus({ preventScroll: true })
      else if (left > 0) requestAnimationFrame(() => attempt(left - 1))
    }
    attempt(4)
  }

  // Folders gone from the tree are forgotten; the open doc's row is shown (Obsidian's "reveal").
  createEffect(
    on(props.tree, (tree) => {
      if (tree !== undefined) pruneExpanded(scope(), tree)
    }),
  )
  createEffect(
    on([props.activeDocId, props.tree], ([id, tree]) => {
      if (id === undefined || tree === undefined || !untrack(props.autoReveal)) return
      if (!tree.items.has(id)) return
      revealInExplorer(scope(), tree, id)
      queueMicrotask(() => scrollToRow(id))
    }),
  )
  createEffect(
    on([props.folder, props.tree], ([id, tree]) => {
      if (id === undefined || tree === undefined || !tree.items.has(id)) return
      revealInExplorer(scope(), tree, id)
      setFolderExpanded(scope(), id, true)
      setSelection({ focus: id, anchor: id, selected: new Set([id]) })
      queueMicrotask(() => scrollToRow(id))
    }),
  )

  const itemsOf = (ids: ReadonlyArray<string>): ReadonlyArray<ExplorerItem> => {
    const tree = props.tree()
    if (tree === undefined) return []
    return outermost(tree, ids).flatMap((id) => {
      const item = tree.items.get(id)
      return item === undefined ? [] : [item]
    })
  }

  /** What an action on `id` covers: the selection when `id` is in it, else `id` alone. */
  const targetsOf = (id: string): ReadonlyArray<string> =>
    selection().selected.has(id) ? selectedInOrder(rows(), selection()) : [id]

  const removeItems = (ids: ReadonlyArray<string>) => {
    const items = itemsOf(ids)
    if (items.length === 0 || !props.writable()) return
    const at = Math.min(...items.map((item) => indexOf().get(item.id) ?? 0))
    props.remove(items, () => {
      setSelection(EMPTY_SELECTION)
      // The row now at the place of the first deleted one, or the last row.
      setTimeout(() => {
        const list = rows()
        const next = list[Math.min(at, list.length - 1)]?.item.id
        if (next === undefined) return
        setSelection({ focus: next, anchor: next, selected: new Set() })
        if (scroller?.contains(document.activeElement) !== true) focusRow(next)
      }, 250)
    })
  }

  const startRename = (id: string) => {
    if (!props.writable()) return
    setRenaming(id)
  }

  const finishRename = (item: ExplorerItem, title: string | null) => {
    setRenaming(undefined)
    const name = title?.trim() ?? ""
    if (name !== "" && name !== item.node.title) props.rename(item, name)
    focusRow(item.id)
  }

  const openItem = (item: ExplorerItem, mode: OpenMode) => {
    if (item.kind === "doc") {
      props.open(item.id, mode)
      return
    }
    const tree = props.tree()
    const note = tree === undefined ? undefined : folderNote(tree, item)
    if (note !== undefined) props.open(note.id, mode)
  }

  const runCommand = (command: TreeCommand | undefined) => {
    if (command === undefined) return
    switch (command.type) {
      case "expand":
        setFolderExpanded(scope(), command.id, true)
        return
      case "collapse":
        setFolderExpanded(scope(), command.id, false)
        return
      case "open": {
        const item = props.tree()?.items.get(command.id)
        if (item !== undefined) openItem(item, command.side ? "side" : "same")
        return
      }
      case "rename":
        startRename(command.id)
        return
      case "delete":
        removeItems(command.ids)
        return
      case "move":
        if (props.writable()) props.move(command.plan)
        return
    }
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (!(event.target instanceof HTMLElement) || event.target.closest("input") !== null) return
    const current = view()
    if (current === undefined) return
    const focused = event.target.closest<HTMLElement>("[data-row-id]")?.dataset.rowId ?? null
    const base = focused === selection().focus ? selection() : { ...selection(), focus: focused }
    const result = treeKey(current, base, {
      key: event.key,
      shift: event.shiftKey,
      alt: event.altKey,
      mod: event.ctrlKey || event.metaKey,
      at: event.timeStamp,
    })
    if (result === undefined) {
      if (event.key === "Escape" && selection().selected.size > 0) {
        setSelection({ ...selection(), selected: new Set() })
        event.preventDefault()
        event.stopPropagation()
      }
      return
    }
    event.preventDefault()
    setSelection(result.selection)
    runCommand(result.command)
    if (result.command?.type !== "rename" && result.selection.focus !== focused) {
      focusRow(result.selection.focus)
    }
  }

  const onRowClick = (event: MouseEvent, row: TreeRow) => {
    if (drag.swallowsClick()) {
      event.preventDefault()
      return
    }
    const id = row.item.id
    const mod = event.ctrlKey || event.metaKey
    if (event.shiftKey || event.altKey) {
      event.preventDefault()
      setSelection(clickSelect(rows(), selection(), id, { shift: event.shiftKey, mod: true }))
      return
    }
    event.preventDefault()
    setSelection({ focus: id, anchor: id, selected: new Set() })
    if (row.item.kind === "folder") {
      if (row.expandable) setFolderExpanded(scope(), id, !row.expanded)
      openItem(row.item, mod ? "new-tab" : "same")
      return
    }
    openItem(row.item, mod ? "new-tab" : "same")
  }

  // One menu for every row: it opens for the row right-clicked or whose "…" was pressed.
  const [menuFor, setMenuFor] = createSignal<string>()
  let openMenuAt: ((anchor: HTMLElement, fromKeyboard: boolean) => void) | undefined

  const [moving, setMoving] = createSignal<ReadonlyArray<string>>()

  const menuEntries = (): ReadonlyArray<MenuEntry> => {
    const id = menuFor()
    const tree = props.tree()
    const item = id === undefined ? undefined : tree?.items.get(id)
    if (item === undefined || tree === undefined) return []
    return itemMenuEntries({
      item,
      ids: targetsOf(item.id),
      writable: props.writable(),
      open: props.open,
      create: props.create,
      startRename,
      move: setMoving,
      remove: removeItems,
      extra: props.itemEntries?.(item) ?? [],
    })
  }

  const createAndRename = (kind: "doc" | "folder") =>
    void props.create(kind).then((created) => {
      if (created !== undefined && kind === "folder") startRename(created)
    })

  const rowContext: RowContext = {
    rows,
    projectSlug: props.scope.projectSlug,
    rowHeight,
    selection,
    setSelection,
    renaming,
    dragging,
    drop,
    isTabStop,
    isCurrent,
    isDropTarget,
    onClick: onRowClick,
    open: openItem,
    finishRename,
    openMenu: (id, anchor, fromKeyboard) => {
      setMenuFor(id)
      openMenuAt?.(anchor, fromKeyboard)
    },
  }

  return (
    <div class="flex h-full min-h-0 flex-col">
      <ExplorerToolbar
        writable={props.writable()}
        order={props.order()}
        onOrder={props.onOrder}
        onNew={createAndRename}
        newEntries={props.newEntries()}
        onMoreOpen={props.onMoreOpen}
        canReveal={props.activeDocId() !== undefined}
        onReveal={() => {
          const id = props.activeDocId()
          const tree = props.tree()
          if (id === undefined || tree === undefined) return
          revealInExplorer(scope(), tree, id)
          setSelection({ focus: id, anchor: id, selected: new Set() })
          focusRow(id)
        }}
        onCollapseAll={() => collapseAll(scope())}
        toolEntries={props.toolEntries?.() ?? []}
      />
      <div class="shrink-0 px-2 pb-2">
        <SearchField
          size="sm"
          value={filter()}
          onValueChange={setFilter}
          aria-label={t`Filter docs`}
          placeholder={t`Filter`}
        />
      </div>
      {/* Always drawn, so the virtualizer measures it from the start, whatever loads later. */}
      <div
        ref={(element) => {
          scroller = element
          setScrollerEl(element)
        }}
        class="min-h-0 flex-1 overflow-y-auto px-2 pb-2"
      >
        <Show
          when={props.tree()}
          fallback={<ExplorerLoading failed={props.failed()} onRetry={props.onRetry} />}
        >
          {/* No docs: the middle of the screen says so, the screen's one empty state. */}
          <Show when={rows().length > 0 || filter() !== ""}>
            <ContextMenu
              label={t`Doc actions`}
              entries={menuEntries()}
              accepts={(target) => {
                const id = target.closest<HTMLElement>("[data-row-id]")?.dataset.rowId
                if (id !== undefined) setMenuFor(id)
                return id !== undefined
              }}
              opener={(openAt) => (openMenuAt = openAt)}
            >
              <div
                role="tree"
                tabIndex={-1}
                aria-label={t`Docs`}
                aria-multiselectable="true"
                class="relative w-full"
                style={{ height: `${rows().length * rowHeight()}px` }}
                onKeyDown={onKeyDown}
                onPointerDown={drag.onPointerDown}
              >
                <For each={virtual.rows().map((row) => row.index)}>
                  {(index) => <ExplorerRow index={index} context={rowContext} />}
                </For>
              </div>
            </ContextMenu>
            <Show when={filter() !== "" && rows().length === 0}>
              <p class="px-2 py-3 text-sm text-fg-subtle">{t`No docs match.`}</p>
            </Show>
          </Show>
          <Show when={filter() === ""}>{props.footer}</Show>
        </Show>
      </div>
      <p class="sr-only" aria-live="polite">
        {announcement()}
      </p>
      <MoveDialog
        ids={moving()}
        tree={props.tree()}
        scope={props.scope.scopeId}
        scopeTitle={props.scopeTitle}
        onMove={(plan) => {
          props.move(plan)
          setAnnouncement(plural(plan.ids.length, { one: "Moved # item", other: "Moved # items" }))
        }}
        onClose={() => setMoving(undefined)}
      />
    </div>
  )
}
