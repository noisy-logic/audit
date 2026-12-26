import {
  memo,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from "react"
import { Link, useNavigate } from "@tanstack/react-router"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import { Input } from "@audit/ui/input.tsx"
import { Toolbar } from "@audit/ui/toolbar.tsx"
import { callApi } from "@audit/web-core/api"
import { errorKind } from "@audit/web-core/errors"
import { openTab } from "./doc-tabs.ts"
import { requestPaneCommand } from "./pane-commands.ts"
import { invalidateDoc } from "@audit/web-core/docs/queries"
import { useLingui } from "@lingui/react/macro"
import {
  DndContext,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core"
import { ChevronDown, ChevronRight, MoreHorizontal } from "lucide-react"
import type { DocNode } from "@audit/domain/docs/schema"
import type { DocId, EntityId } from "@audit/domain/ids"
import { Button } from "@audit/ui/button.tsx"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@audit/ui/dialog.tsx"
import { Label } from "@audit/ui/label.tsx"
import { Select } from "@audit/ui/select.tsx"
import { ConfirmDialog } from "../actions/confirm-dialog.tsx"
import { EntityActionPrompt, EntityContextMenu } from "../actions/entity-menu.tsx"
import { useMoveDoc } from "../actions/doc-actions.ts"
import type { EntityTarget } from "../actions/types.ts"
import {
  ancestorIds,
  buildTree,
  descendantCounts,
  moveFor,
  sortTree,
  subtreeIds,
  visibleRows,
  type DropPlacement,
  type MoveTarget,
  type TreeNode,
  type TreeOrder,
} from "@audit/web-core/docs/tree"

interface DocTreeProps {
  readonly docs: ReadonlyArray<DocNode>
  readonly activeDocId: DocId | null
  /** Project key for doc links and menu actions; `undefined` in the workspace space. */
  readonly projectKey?: string | undefined
  /** Route for a doc, so the tree works in both the space and project areas. */
  readonly hrefFor: (docId: DocId) => string
  /** Opens a doc beside the current one (Shift+Enter, or the row's action menu). */
  readonly onOpenSide?: ((docId: DocId) => void) | undefined
  /** Opens a doc in a tab group below the current one. */
  readonly onOpenBelow?: ((docId: DocId) => void) | undefined
  /** Opens the vault import dialog with the doc as the folder to import under. */
  readonly onImportVault?: ((docId: DocId) => void) | undefined
  /** Adds or removes docs from the reader's bookmarks. */
  readonly onToggleBookmark?: ((docs: ReadonlyArray<DocNode>) => void) | undefined
  readonly bookmarked?: ReadonlySet<string> | undefined
  /** Sibling order; `manual` is the stored order, the only one drag and drop can change. */
  readonly order?: TreeOrder | undefined
  /** Expand the active doc's ancestors and scroll it into view whenever it changes. */
  readonly autoReveal?: boolean | undefined
  /** Bumped to reveal the active doc once (the "Reveal in file tree" command). */
  readonly revealRequest?: number | undefined
  /** Where "Top level" moves selected docs: the project or the space. */
  readonly rootId?: EntityId | undefined
  /** Collapsed rows; the tree keeps its own when the caller does not. */
  readonly collapsed?: ReadonlySet<string> | undefined
  readonly onCollapsedChange?: ((next: ReadonlySet<string>) => void) | undefined
}

const ROW_ATTR = "data-doc-row"
const TOP = "top"
const BAR_BUTTON =
  "rounded px-1 hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus"
/** Typed letters within this many milliseconds search together ("ab" finds "About"). */
const TYPEAHEAD_MS = 600

/**
 * The file tree: docs as an indented tree, like Obsidian's file explorer, and one tab stop with
 * the ARIA tree keys: arrows move and fold, Home and End jump, letters find, Enter opens, Space
 * selects, Shift with an arrow extends the selection, F2 renames, Delete asks to delete. Drag to
 * reorder or nest (several at once once selected); Alt/Option-click and Shift-click select;
 * Ctrl/⌘-click opens in a new tab. One context menu serves every row, so a tree of thousands of
 * docs stays cheap to render.
 */
export const DocTree = ({
  docs,
  activeDocId,
  projectKey,
  hrefFor,
  onOpenSide,
  onOpenBelow,
  onImportVault,
  onToggleBookmark,
  bookmarked,
  order = "manual",
  autoReveal = true,
  revealRequest,
  collapsed: controlled,
  onCollapsedChange,
  rootId,
}: DocTreeProps) => {
  const { t } = useLingui()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const move = useMoveDoc()
  const [own, setOwn] = useState<ReadonlySet<string>>(new Set())
  const collapsed = controlled ?? own
  const setCollapsed = onCollapsedChange ?? setOwn
  const [announcement, setAnnouncement] = useState("")
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const anchor = useRef<string | null>(null)
  const [menuId, setMenuId] = useState<string | null>(null)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [bulk, setBulk] = useState<"move" | "delete" | null>(null)
  const [bulkPending, setBulkPending] = useState(false)
  const [moveTarget, setMoveTarget] = useState<string>(TOP)
  const listRef = useRef<HTMLUListElement>(null)
  // A drag starts only after the pointer moves: a drag swallows the click that ends it, so a
  // plain click on a row would skip the router and reload the whole page at the link's href.
  // Keyboard users move docs with the menu's Move items, so Space stays free to select.
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }))
  const tree = useMemo(() => sortTree(buildTree(docs), order), [docs, order])
  const counts = useMemo(() => descendantCounts(tree), [tree])
  const rows = useMemo(() => visibleRows(tree, collapsed), [tree, collapsed])
  const byId = useMemo(() => new Map(docs.map((doc) => [doc.id as string, doc])), [docs])
  const positions = useMemo(() => {
    const result = new Map<string, readonly [number, number]>()
    const walk = (nodes: ReadonlyArray<TreeNode>) =>
      nodes.forEach((node, index) => {
        result.set(node.doc.id, [index + 1, nodes.length])
        walk(node.children)
      })
    walk(tree)
    return result
  }, [tree])

  // The row that holds the tree's one tab stop. When it goes (deleted, moved under a folded
  // parent), the stop passes to the row now at its place.
  const [focusId, setFocusId] = useState<string | null>(null)
  // Where the focused row was last drawn, for the row that takes its place.
  const [focusIndex, setFocusIndex] = useState(0)
  const focusedIndex = focusId === null ? -1 : rows.findIndex((row) => row.doc.id === focusId)
  if (focusedIndex >= 0 && focusedIndex !== focusIndex) setFocusIndex(focusedIndex)
  const tabId =
    focusedIndex >= 0
      ? focusId
      : focusId === null && activeDocId !== null && rows.some((row) => row.doc.id === activeDocId)
        ? activeDocId
        : (rows[Math.min(focusIndex, rows.length - 1)]?.doc.id ?? null)
  // Whether focus was in the tree when its row went away, so it comes back after the refetch.
  const ownsFocus = useRef(false)
  // Set by Delete: its confirm takes focus away, and when it closes without a trigger to return
  // to, focus falls to the page; the tree takes it back once the row is gone.
  const restoreAfterDelete = useRef(false)
  const typed = useRef({ text: "", at: 0 })
  // Delete on a row; the count keys a fresh prompt for each press.
  const [deleteRequest, setDeleteRequest] = useState({ id: "", n: 0 })

  const rename = useMutation({
    mutationFn: (vars: { readonly doc: DocNode; readonly title: string }) =>
      callApi((api) =>
        api.docs.rename({
          params: { docId: vars.doc.id },
          payload: { title: vars.title, version: vars.doc.version },
        }),
      ),
    onSuccess: (_node, vars) => {
      setRenamingId(null)
      void invalidateDoc(queryClient, vars.doc.id)
    },
    onError: () => toast.error(t`Could not rename the doc`),
  })

  // Reveal: open the active doc's folders and bring its row into view.
  const reveal = () => {
    if (activeDocId === null) return
    const above = ancestorIds(docs, activeDocId)
    if (above.some((id) => collapsed.has(id))) {
      const next = new Set(collapsed)
      for (const id of above) next.delete(id)
      setCollapsed(next)
    }
    requestAnimationFrame(() =>
      listRef.current
        ?.querySelector(`[${ROW_ATTR}="${CSS.escape(activeDocId)}"]`)
        ?.scrollIntoView({ block: "nearest" }),
    )
  }
  const onReveal = useEffectEvent(reveal)
  useEffect(() => {
    if (autoReveal) onReveal()
  }, [activeDocId, autoReveal])
  useEffect(() => {
    if (revealRequest !== undefined && revealRequest > 0) onReveal()
  }, [revealRequest])

  const focusRow = (id: string) => {
    setFocusId(id)
    const element = listRef.current?.querySelector<HTMLElement>(`[${ROW_ATTR}="${CSS.escape(id)}"]`)
    element?.focus({ preventScroll: true })
    element?.scrollIntoView({ block: "nearest" })
  }

  // A refetch, a move or a delete can take the focused row out of the page; focus then lands on
  // the body. Put it back on the tree's stop, as Obsidian keeps it in the file explorer.
  useEffect(() => {
    if (!(ownsFocus.current || restoreAfterDelete.current) || tabId === null) return
    const current = document.activeElement
    if (current !== null && current !== document.body) return
    restoreAfterDelete.current = false
    // The row's own focus handler records it as the tree's stop.
    listRef.current
      ?.querySelector<HTMLElement>(`[${ROW_ATTR}="${CSS.escape(tabId)}"]`)
      ?.focus({ preventScroll: true })
  })

  /** Opens a doc as a click on its row would: Shift beside, Ctrl/⌘ in a new tab. */
  const openRow = (event: KeyboardEvent, id: DocId) => {
    if (event.shiftKey && onOpenSide !== undefined) {
      onOpenSide(id)
      return
    }
    if (event.ctrlKey || event.metaKey) openTab({ id, projectKey: projectKey ?? null })
    anchor.current = id
    void navigate({ to: hrefFor(id) })
    if (!(event.ctrlKey || event.metaKey)) requestPaneCommand(id, "focus")
  }

  const extendTo = (from: number, to: number) => {
    const start = rows.findIndex((row) => row.doc.id === anchor.current)
    const origin = start < 0 ? from : start
    if (start < 0) anchor.current = rows[from]?.doc.id ?? null
    const [low, high] = origin < to ? [origin, to] : [to, origin]
    setSelected(new Set(rows.slice(low, high + 1).map((row) => row.doc.id)))
  }

  const onTreeKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    const target = event.target as HTMLElement
    // Keys typed in the rename field stay there.
    if (target.closest("input, textarea") !== null) return
    const id = target.closest(`[${ROW_ATTR}]`)?.getAttribute(ROW_ATTR)
    if (id === null || id === undefined) return
    const index = rows.findIndex((row) => row.doc.id === id)
    const node = rows[index]
    if (node === undefined) return
    const go = (next: number) => {
      const row = rows[Math.max(0, Math.min(rows.length - 1, next))]
      if (row === undefined) return
      if (event.shiftKey) extendTo(index, rows.indexOf(row))
      focusRow(row.doc.id)
    }
    const plain = !event.altKey && !event.ctrlKey && !event.metaKey
    // Any other key ends what was being typed.
    if (event.key.length !== 1) typed.current = { text: "", at: 0 }
    switch (event.key) {
      case "ArrowDown":
        if (!plain) return
        go(index + 1)
        break
      case "ArrowUp":
        if (!plain) return
        go(index - 1)
        break
      case "Home":
        go(0)
        break
      case "End":
        go(rows.length - 1)
        break
      case "ArrowRight":
        if (!plain || node.children.length === 0) return
        if (collapsed.has(id)) toggle(id)
        else focusRow(node.children[0]!.doc.id)
        break
      case "ArrowLeft":
        if (!plain) return
        if (node.children.length > 0 && !collapsed.has(id)) toggle(id)
        else if (byId.has(node.doc.parentId)) focusRow(node.doc.parentId)
        break
      case "Enter":
        openRow(event, id as DocId)
        break
      case " ": {
        if (!plain || event.shiftKey) return
        const next = new Set(selected)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        anchor.current = id
        setSelected(next)
        break
      }
      case "F2":
        setRenamingId(id)
        break
      case "Delete":
        restoreAfterDelete.current = true
        if (selected.size > 0) setBulk("delete")
        else setDeleteRequest((current) => ({ id, n: current.n + 1 }))
        break
      case "Escape":
        if (selected.size === 0) return
        setSelected(new Set())
        break
      default: {
        // Letters find the next row whose name starts with what was typed.
        if (!plain || event.key.length !== 1 || event.key === " ") return
        const now = event.timeStamp
        const fresh = now - typed.current.at > TYPEAHEAD_MS
        // `?` opens the shortcut list (`ShortcutsHelp`) unless it continues a name being typed.
        if (event.key === "?" && fresh) return
        const typedText = fresh ? event.key : typed.current.text + event.key
        typed.current = { text: typedText, at: now }
        // One letter, or the same letter again and again, moves on to the next match; more
        // letters refine this one.
        const repeat = [...typedText].every((char) => char === event.key)
        const text = repeat ? event.key : typedText
        const needle = text.toLocaleLowerCase()
        const from = repeat ? index + 1 : index
        const name = (row: TreeNode) => (row.doc.title || t`Untitled`).toLocaleLowerCase()
        const match =
          rows.slice(from).find((row) => name(row).startsWith(needle)) ??
          rows.slice(0, from).find((row) => name(row).startsWith(needle))
        if (match !== undefined) focusRow(match.doc.id)
      }
    }
    event.preventDefault()
    event.stopPropagation()
  }

  /** Moves `ids` together, in this order, as one change: all of them or none. */
  const moveMany = async (ids: ReadonlyArray<DocId>, plan: MoveTarget) => {
    try {
      await callApi((api) =>
        api.docs.moveMany({
          payload: {
            docs: ids.map((id) => {
              const version = byId.get(id)?.version
              return version === undefined ? { docId: id } : { docId: id, version }
            }),
            parentId: plan.parentId,
            ...(plan.afterId === undefined ? {} : { afterId: plan.afterId }),
          },
        }),
      )
      toast.success(t`Moved ${ids.length} documents.`)
    } catch (error) {
      toast.error(
        errorKind(error) === "conflict"
          ? t`A document changed elsewhere, so none were moved. Try again.`
          : t`Could not move the documents; none were moved.`,
      )
    }
    void queryClient.invalidateQueries({ queryKey: ["docs"] })
  }

  /** The selected docs in tree order, without those inside another selected doc. */
  const selectedRoots = () => {
    const ids = rows.map((row) => row.doc.id as DocId).filter((id) => selected.has(id))
    return ids.filter((id) => !ancestorIds(docs, id).some((above) => selected.has(above)))
  }
  // A doc cannot move into itself or anything below it.
  const blockedTargets = new Set<string>(
    bulk === "move" ? [...selected].flatMap((id) => [...subtreeIds(docs, id as DocId)]) : [],
  )

  const moveSelected = async (parentId: EntityId) => {
    setBulkPending(true)
    await moveMany(selectedRoots(), { parentId })
    // The dialog closes without a trigger to return to; focus comes back to the tree.
    ownsFocus.current = true
    setBulkPending(false)
    setBulk(null)
    setSelected(new Set())
  }

  const deleteSelected = async () => {
    setBulkPending(true)
    let deleted = 0
    for (const id of selectedRoots()) {
      try {
        await callApi((api) => api.docs.delete({ params: { docId: id }, payload: {} }))
        deleted++
      } catch {
        // Counted below: the rest still go.
      }
    }
    const total = selectedRoots().length
    if (deleted === total) toast.success(t`Deleted ${deleted} documents.`)
    else toast.error(t`Deleted ${deleted} of ${total} documents; you may not delete the others.`)
    // The dialog closes without a trigger to return to; focus comes back to the tree.
    ownsFocus.current = true
    setBulkPending(false)
    setBulk(null)
    setSelected(new Set())
    void queryClient.invalidateQueries({ queryKey: ["docs"] })
  }

  const onDragEnd = (event: DragEndEvent) => {
    const { active, over } = event
    if (over === null || active.id === over.id) return
    const activeRect = active.rect.current.translated ?? active.rect.current.initial
    if (activeRect === null) return
    const pointer = activeRect.top + activeRect.height / 2
    const ratio = (pointer - over.rect.top) / over.rect.height
    const placement: DropPlacement = ratio < 0.25 ? "before" : ratio > 0.75 ? "after" : "inside"
    const docId = String(active.id) as DocId
    const targetId = String(over.id) as DocId
    // A selected doc inside another selected doc travels with it, so only the roots move.
    const group = selected.has(docId) ? selectedRoots() : [docId]
    // Nothing moves into itself or below itself.
    if (group.some((id) => subtreeIds(docs, id).has(targetId))) return
    const lead = group.includes(docId) ? docId : group[0]!
    const plan = moveFor(docs, lead, targetId, placement)
    if (plan === undefined) return
    if (group.length === 1) {
      setAnnouncement(t`Moved document.`)
      move(lead, plan, t`Moved document.`)
      return
    }
    setAnnouncement(t`Moved ${group.length} documents.`)
    void moveMany(group, plan)
  }

  const toggle = (id: string) => {
    const next = new Set(collapsed)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setCollapsed(next)
  }

  const onRowClick = (event: MouseEvent, node: TreeNode) => {
    const id = node.doc.id
    if (event.altKey) {
      // Alt/Option-click adds or removes one doc from the selection.
      event.preventDefault()
      const next = new Set(selected)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      anchor.current = id
      setSelected(next)
      return
    }
    if (event.shiftKey) {
      event.preventDefault()
      const from = rows.findIndex((row) => row.doc.id === (anchor.current ?? activeDocId))
      const to = rows.findIndex((row) => row.doc.id === id)
      const [start, end] = from < 0 ? [to, to] : from < to ? [from, to] : [to, from]
      setSelected(new Set(rows.slice(start, end + 1).map((row) => row.doc.id)))
      return
    }
    if (event.ctrlKey || event.metaKey) {
      // Ctrl/⌘-click opens the doc in a new tab, as in Obsidian.
      event.preventDefault()
      openTab({ id: id as DocId, projectKey: projectKey ?? null })
      void navigate({ to: hrefFor(id as DocId) })
      return
    }
    anchor.current = id
    setFocusId(id)
    if (selected.size > 0) setSelected(new Set())
    // As in Obsidian, the opened note takes focus.
    requestPaneCommand(id as DocId, "focus")
  }

  const menuDoc = (menuId === null ? undefined : byId.get(menuId)) ?? rows[0]?.doc
  const selectedDocs = docs.filter((doc) => selected.has(doc.id))
  const menuTarget: EntityTarget | null =
    menuDoc === undefined
      ? null
      : {
          kind: "doc",
          doc: menuDoc,
          projectKey,
          onRename: () => setRenamingId(menuDoc.id),
          onOpenSide: onOpenSide === undefined ? undefined : () => onOpenSide(menuDoc.id),
          onOpenBelow: onOpenBelow === undefined ? undefined : () => onOpenBelow(menuDoc.id),
          onImportVault: onImportVault === undefined ? undefined : () => onImportVault(menuDoc.id),
          onOpenTab: () => {
            openTab({ id: menuDoc.id, projectKey: projectKey ?? null })
            void navigate({ to: hrefFor(menuDoc.id) })
          },
          onToggleBookmark:
            onToggleBookmark === undefined ? undefined : () => onToggleBookmark([menuDoc]),
          bookmarked: bookmarked?.has(menuDoc.id) ?? false,
        }

  /** Remembers which row a context menu (right-click, Shift+F10, long press) is for. */
  const pickRow = (target: EventTarget | null) => {
    if (!(target instanceof Element)) return
    const id = target.closest(`[${ROW_ATTR}]`)?.getAttribute(ROW_ATTR)
    if (id !== null && id !== undefined) setMenuId(id)
  }

  const list = (
    <ul
      ref={listRef}
      role="tree"
      aria-label={t`Documents`}
      aria-multiselectable="true"
      className="space-y-px"
      onContextMenuCapture={(event) => pickRow(event.target)}
      onPointerDownCapture={(event) => pickRow(event.target)}
      onFocusCapture={(event) => {
        ownsFocus.current = true
        restoreAfterDelete.current = false
        pickRow(event.target)
      }}
      onBlurCapture={(event) => {
        const left = event.target
        const next = event.relatedTarget
        if (next !== null) {
          if (!event.currentTarget.contains(next)) ownsFocus.current = false
          return
        }
        // No new focus: the row left the page (keep owning it) or the reader clicked away.
        requestAnimationFrame(() => {
          if (left.isConnected && !listRef.current?.contains(document.activeElement)) {
            ownsFocus.current = false
          }
        })
      }}
      onKeyDown={onTreeKeyDown}
    >
      {rows.map((node) => (
        <TreeRow
          key={node.doc.id}
          node={node}
          position={positions.get(node.doc.id) ?? [1, 1]}
          tabbable={node.doc.id === tabId}
          onFocusRow={setFocusId}
          count={counts.get(node.doc.id)}
          expanded={!collapsed.has(node.doc.id) && node.children.length > 0}
          active={node.doc.id === activeDocId}
          selected={selected.has(node.doc.id)}
          renaming={renamingId === node.doc.id}
          renamePending={rename.isPending}
          href={hrefFor(node.doc.id as DocId)}
          onToggle={toggle}
          onClick={onRowClick}
          onRename={(doc, title) => {
            const next = title.trim()
            if (next === "" || next === doc.title) setRenamingId(null)
            else rename.mutate({ doc, title: next })
          }}
          onCancelRename={() => setRenamingId(null)}
        />
      ))}
    </ul>
  )
  const deleteDoc = byId.get(deleteRequest.id)

  return (
    <div>
      <output aria-live="polite" className="sr-only">
        {announcement}
      </output>
      {selected.size > 0 && (
        <Toolbar
          aria-label={t`Selected documents`}
          className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-md bg-tint px-2 py-1 text-xs"
        >
          <span className="me-auto whitespace-nowrap tabular-nums">{t`${selected.size} selected`}</span>
          {onToggleBookmark !== undefined && (
            <button
              type="button"
              className="rounded px-1 hover:underline focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none"
              onClick={() => {
                onToggleBookmark(selectedDocs)
                setSelected(new Set())
              }}
            >
              {t`Bookmark`}
            </button>
          )}
          {rootId !== undefined && (
            <button type="button" className={BAR_BUTTON} onClick={() => setBulk("move")}>
              {t`Move…`}
            </button>
          )}
          <button type="button" className={BAR_BUTTON} onClick={() => setBulk("delete")}>
            {t`Delete…`}
          </button>
          <button
            type="button"
            className="rounded px-1 hover:underline focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none"
            onClick={() => setSelected(new Set())}
          >
            {t`Clear selection`}
          </button>
        </Toolbar>
      )}
      {deleteDoc !== undefined && (
        <EntityActionPrompt
          key={deleteRequest.n}
          target={{ kind: "doc", doc: deleteDoc, projectKey }}
          actionId="delete"
        />
      )}
      <ConfirmDialog
        open={bulk === "delete"}
        title={t`Delete ${selected.size} documents?`}
        description={t`They and the documents inside them are removed from the tree. Documents you may not delete are left as they are.`}
        confirmLabel={t`Delete`}
        pending={bulkPending}
        onOpenChange={(open) => {
          if (open) return
          setBulk(null)
          // Opened by Delete or the selection bar, not a trigger: focus comes back to the tree.
          ownsFocus.current = true
        }}
        onConfirm={() => void deleteSelected()}
      />
      <Dialog
        open={bulk === "move"}
        onOpenChange={(open) => {
          if (!open) setBulk(null)
        }}
      >
        <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>{t`Move ${selected.size} documents`}</DialogTitle>
          </DialogHeader>
          <Label htmlFor="bulk-move-target">{t`Move to`}</Label>
          <Select
            id="bulk-move-target"
            value={moveTarget}
            onValueChange={setMoveTarget}
            options={[
              { value: TOP, label: t`Top level` },
              ...rows
                .filter((row) => !blockedTargets.has(row.doc.id))
                .map((row) => ({
                  value: row.doc.id as string,
                  label: `${"\u2003".repeat(row.depth)}${row.doc.title || t`Untitled`}`,
                })),
            ]}
          />
          <DialogFooter>
            <Button
              type="button"
              disabled={bulkPending}
              onClick={() =>
                void moveSelected(
                  moveTarget === TOP ? (rootId as EntityId) : (moveTarget as EntityId),
                )
              }
            >
              {t`Move`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <DndContext
        sensors={sensors}
        onDragEnd={onDragEnd}
        accessibility={{
          announcements: {
            onDragStart: ({ active }) =>
              t`Picked up ${byId.get(String(active.id))?.title ?? String(active.id)}.`,
            onDragOver: ({ over }) =>
              over === null ? t`No longer over a drop target.` : t`Over a drop target.`,
            onDragEnd: ({ over }) => (over === null ? t`Drop cancelled.` : t`Dropped.`),
            onDragCancel: () => t`Drag cancelled.`,
          },
        }}
      >
        {menuTarget === null ? (
          list
        ) : (
          <EntityContextMenu target={menuTarget}>{list}</EntityContextMenu>
        )}
      </DndContext>
    </div>
  )
}

interface TreeRowProps {
  readonly node: TreeNode
  /** Place among its siblings and their number, as `aria-posinset` and `aria-setsize`. */
  readonly position: readonly [number, number]
  /** Holds the tree's one tab stop. */
  readonly tabbable: boolean
  readonly onFocusRow: (id: string) => void
  readonly count: number | undefined
  readonly expanded: boolean
  readonly active: boolean
  readonly selected: boolean
  readonly renaming: boolean
  readonly renamePending: boolean
  readonly href: string
  readonly onToggle: (id: string) => void
  readonly onClick: (event: MouseEvent, node: TreeNode) => void
  readonly onRename: (doc: DocNode, title: string) => void
  readonly onCancelRename: () => void
}

/** Opens the tree's shared context menu for this row, placed at the row's "…" button. */
const openRowMenu = (button: HTMLElement) => {
  const rect = button.getBoundingClientRect()
  button.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: rect.left + rect.width / 2,
      clientY: rect.bottom,
      button: 2,
    }),
  )
}

const TreeRow = memo(function TreeRow({
  node,
  position,
  tabbable,
  onFocusRow,
  count,
  expanded,
  active,
  selected,
  renaming,
  renamePending,
  href,
  onToggle,
  onClick,
  onRename,
  onCancelRename,
}: TreeRowProps) {
  const { t } = useLingui()
  const { doc } = node
  const [title, setTitle] = useState(doc.title)
  const drag = useDraggable({ id: doc.id })
  const drop = useDroppable({ id: doc.id })
  const hasChildren = node.children.length > 0
  const name = doc.title || t`Untitled`
  const rowRef = useRef<HTMLLIElement>(null)
  // Leaving the rename field with Enter or Escape unmounts it; focus returns to the row.
  const wasRenaming = useRef(renaming)
  useEffect(() => {
    const ended = wasRenaming.current && !renaming
    wasRenaming.current = renaming
    if (!ended) return
    const current = document.activeElement
    if (current === null || current === document.body) rowRef.current?.focus()
  }, [renaming])
  return (
    <li
      ref={rowRef}
      role="treeitem"
      aria-label={name}
      aria-level={node.depth + 1}
      aria-posinset={position[0]}
      aria-setsize={position[1]}
      aria-expanded={hasChildren ? expanded : undefined}
      aria-selected={selected}
      aria-current={active ? "page" : undefined}
      tabIndex={tabbable ? 0 : -1}
      onFocus={() => onFocusRow(doc.id)}
      {...{ [ROW_ATTR]: doc.id }}
      className="group/row relative rounded-md focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus"
    >
      <div
        ref={(element) => {
          drag.setNodeRef(element)
          drop.setNodeRef(element)
        }}
        style={{ paddingInlineStart: node.depth * 14 }}
        className={`group flex min-h-7 items-center gap-0.5 rounded-md pe-1 text-fg-muted ${
          drop.isOver ? "ring-1 ring-accent" : ""
        } ${active ? "bg-tint font-medium text-fg-strong" : selected ? "bg-accent/15 text-fg" : "hover:bg-tint/60 hover:text-fg"} ${
          drag.isDragging ? "opacity-50" : ""
        }`}
      >
        {hasChildren ? (
          <button
            type="button"
            tabIndex={-1}
            aria-hidden="true"
            onClick={() => onToggle(doc.id)}
            className="rounded p-0.5 text-fg-muted"
          >
            {expanded ? (
              <ChevronDown className="size-3.5" />
            ) : (
              <ChevronRight className="size-3.5" />
            )}
          </button>
        ) : (
          <span className="inline-block w-4.5" aria-hidden="true" />
        )}
        {renaming ? (
          <Input
            ref={(element) => element?.focus()}
            aria-label={t`Rename document`}
            defaultValue={doc.title}
            maxLength={200}
            disabled={renamePending}
            className="h-6 min-w-0 flex-1 text-sm"
            onChange={(event) => setTitle(event.target.value)}
            onFocus={(event) => {
              setTitle(doc.title)
              event.currentTarget.select()
            }}
            onBlur={onCancelRename}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault()
                onRename(doc, title)
              } else if (event.key === "Escape") {
                event.preventDefault()
                onCancelRename()
              }
            }}
          />
        ) : (
          <Link
            to={href}
            tabIndex={-1}
            className="min-w-0 flex-1 truncate rounded px-1 py-0.5 text-sm"
            {...drag.listeners}
            onClick={(event) => onClick(event, node)}
          >
            {doc.icon !== null && <span aria-hidden="true">{doc.icon} </span>}
            {name}
          </Link>
        )}
        {count !== undefined && (
          <span
            className="shrink-0 px-1 text-xs text-fg-muted tabular-nums"
            aria-label={t`${count} documents inside`}
          >
            {count}
          </span>
        )}
        <button
          type="button"
          tabIndex={-1}
          aria-label={t`Actions for ${name}`}
          aria-haspopup="menu"
          onClick={(event) => openRowMenu(event.currentTarget)}
          className="inline-flex size-6 shrink-0 items-center justify-center rounded text-fg-muted opacity-0 group-hover:opacity-100 group-focus-visible/row:opacity-100 pointer-coarse:size-11 pointer-coarse:opacity-100"
        >
          <MoreHorizontal aria-hidden="true" className="size-3.5" />
        </button>
      </div>
    </li>
  )
})
