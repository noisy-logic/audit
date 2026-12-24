import { memo, useEffect, useEffectEvent, useMemo, useRef, useState, type MouseEvent } from "react"
import { Link, useNavigate } from "@tanstack/react-router"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import { Input } from "@audit/ui/input.tsx"
import { callApi } from "../../lib/api.ts"
import { errorKind } from "../../lib/errors.ts"
import { openTab } from "./doc-tabs.ts"
import { requestPaneCommand } from "./pane-commands.ts"
import { invalidateDoc } from "./queries.ts"
import { useLingui } from "@lingui/react/macro"
import {
  DndContext,
  KeyboardSensor,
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
import { EntityContextMenu } from "../actions/entity-menu.tsx"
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
} from "./tree.ts"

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
  "rounded px-1 hover:underline focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none"

/**
 * The file tree: docs as an indented tree, like Obsidian's file explorer. Drag to reorder or nest
 * (several at once once selected); Alt/Option-click and Shift-click select; Ctrl/⌘-click opens in
 * a new tab; F2 renames in place. One context menu serves every row, so a tree of thousands of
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
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor),
  )
  const tree = useMemo(() => sortTree(buildTree(docs), order), [docs, order])
  const counts = useMemo(() => descendantCounts(tree), [tree])
  const rows = useMemo(() => visibleRows(tree, collapsed), [tree, collapsed])
  const byId = useMemo(() => new Map(docs.map((doc) => [doc.id as string, doc])), [docs])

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
      onFocusCapture={(event) => pickRow(event.target)}
    >
      {rows.map((node) => (
        <TreeRow
          key={node.doc.id}
          node={node}
          count={counts.get(node.doc.id)}
          expanded={!collapsed.has(node.doc.id) && node.children.length > 0}
          active={node.doc.id === activeDocId}
          selected={selected.has(node.doc.id)}
          renaming={renamingId === node.doc.id}
          renamePending={rename.isPending}
          href={hrefFor(node.doc.id as DocId)}
          onToggle={toggle}
          onClick={onRowClick}
          onOpenSide={onOpenSide}
          onStartRename={setRenamingId}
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

  return (
    <div>
      <output aria-live="polite" className="sr-only">
        {announcement}
      </output>
      {selected.size > 0 && (
        <div
          role="toolbar"
          aria-label={t`Selected documents`}
          className="mb-1 flex items-center gap-2 rounded-md bg-tint px-2 py-1 text-xs"
        >
          <span className="me-auto tabular-nums">{t`${selected.size} selected`}</span>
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
        </div>
      )}
      <ConfirmDialog
        open={bulk === "delete"}
        title={t`Delete ${selected.size} documents?`}
        description={t`They and the documents inside them are removed from the tree. Documents you may not delete are left as they are.`}
        confirmLabel={t`Delete`}
        pending={bulkPending}
        onOpenChange={(open) => {
          if (!open) setBulk(null)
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
  readonly count: number | undefined
  readonly expanded: boolean
  readonly active: boolean
  readonly selected: boolean
  readonly renaming: boolean
  readonly renamePending: boolean
  readonly href: string
  readonly onToggle: (id: string) => void
  readonly onClick: (event: MouseEvent, node: TreeNode) => void
  readonly onOpenSide: ((docId: DocId) => void) | undefined
  readonly onStartRename: (id: string) => void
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
  count,
  expanded,
  active,
  selected,
  renaming,
  renamePending,
  href,
  onToggle,
  onClick,
  onOpenSide,
  onStartRename,
  onRename,
  onCancelRename,
}: TreeRowProps) {
  const { t } = useLingui()
  const { doc } = node
  const docId = doc.id as DocId
  const [title, setTitle] = useState(doc.title)
  const drag = useDraggable({ id: doc.id })
  const drop = useDroppable({ id: doc.id })
  const hasChildren = node.children.length > 0
  const name = doc.title || t`Untitled`
  return (
    <li
      role="treeitem"
      aria-label={name}
      aria-level={node.depth + 1}
      aria-expanded={hasChildren ? expanded : undefined}
      aria-selected={active || selected}
      aria-current={active ? "page" : undefined}
      {...{ [ROW_ATTR]: doc.id }}
      className="relative"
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
            aria-label={expanded ? t`Collapse ${name}` : t`Expand ${name}`}
            onClick={() => onToggle(doc.id)}
            className="rounded p-0.5 text-fg-muted focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none"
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
            className="min-w-0 flex-1 truncate rounded px-1 py-0.5 text-sm focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none"
            {...drag.listeners}
            {...drag.attributes}
            aria-roledescription={t`draggable document`}
            onClick={(event) => onClick(event, node)}
            onKeyDown={(event) => {
              if (event.key === "F2") {
                event.preventDefault()
                onStartRename(doc.id)
              } else if (event.key === "Enter" && event.shiftKey && onOpenSide !== undefined) {
                event.preventDefault()
                onOpenSide(docId)
              }
            }}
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
          aria-label={t`Actions for ${name}`}
          aria-haspopup="menu"
          onClick={(event) => openRowMenu(event.currentTarget)}
          className="inline-flex size-6 shrink-0 items-center justify-center rounded text-fg-muted opacity-0 group-hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none pointer-coarse:size-11 pointer-coarse:opacity-100"
        >
          <MoreHorizontal aria-hidden="true" className="size-3.5" />
        </button>
      </div>
    </li>
  )
})
