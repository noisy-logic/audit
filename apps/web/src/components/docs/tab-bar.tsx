import { useEffect, useRef, type DragEvent, type ReactNode } from "react"
import { useLingui } from "@lingui/react/macro"
import { Link } from "@tanstack/react-router"
import { FileText, Pin, Plus, X } from "lucide-react"
import type { DocNode } from "@audit/domain/docs/schema"
import type { DocId } from "@audit/domain/ids"
import { Button } from "@audit/ui/button.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "@audit/ui/tooltip.tsx"
import { EntityContextMenu } from "../actions/entity-menu.tsx"
import type { DocTab } from "@audit/web-core/docs/tabs"

/** Drag data type of a doc tab, so only tabs (not files or text) can be dropped on tab targets. */
export const TAB_DRAG_TYPE = "application/x-audit-doc-tab"

const acceptsTab = (event: DragEvent) => event.dataTransfer.types.includes(TAB_DRAG_TYPE)

export interface TabBarProps {
  /** Accessible name of the tab list ("Open documents" for the main group). */
  readonly label: string
  readonly tabs: ReadonlyArray<DocTab>
  readonly activeId: DocId | null
  readonly docs: ReadonlyArray<DocNode>
  readonly pinned: ReadonlySet<string>
  readonly bookmarked: ReadonlySet<string>
  /** The address of a tab's doc (for middle-click and copying the link). */
  readonly hrefFor: (tab: DocTab) => string
  /** A plain click on a tab shows it in this group. */
  readonly onActivate: (tab: DocTab) => void
  readonly onClose: (id: DocId) => void
  readonly onCloseOthers: (id: DocId) => void
  readonly onTogglePin: (id: DocId) => void
  readonly onToggleBookmark: (doc: DocNode) => void
  readonly onOpenSide?: ((id: DocId) => void) | undefined
  readonly onOpenBelow?: ((id: DocId) => void) | undefined
  readonly onReveal: (id: DocId) => void
  /** A tab dropped on this bar at `index`, from this group or the other one. */
  readonly onDropTab: (id: DocId, index: number) => void
  /** Opens the new-tab view in this group. */
  readonly onNewTab: () => void
  /** A tab drag started (`true`) or ended (`false`); the editor shows its split drop zones. */
  readonly onDragChange: (dragging: boolean) => void
  /** Controls shown before the tabs and after the new-tab button (sidebar toggles). */
  readonly start?: ReactNode
  readonly end?: ReactNode
  /** The group is the one keys act on. */
  readonly focused: boolean
}

/**
 * A tab group's tab strip, as in Obsidian: tabs with an icon, title and close button (a pin for
 * pinned tabs), a "+" for a new tab, and a menu on each tab. Middle-click closes a tab; dragging
 * reorders tabs, moves them to the other group, or (dropped on the editor's edge) splits.
 */
export const TabBar = ({
  label,
  tabs,
  activeId,
  docs,
  pinned,
  bookmarked,
  hrefFor,
  onActivate,
  onClose,
  onCloseOthers,
  onTogglePin,
  onToggleBookmark,
  onOpenSide,
  onOpenBelow,
  onReveal,
  onDropTab,
  onNewTab,
  onDragChange,
  start,
  end,
  focused,
}: TabBarProps) => {
  const { t } = useLingui()
  const listRef = useRef<HTMLUListElement>(null)
  // The open tab stays in view: when it changes, once its doc has loaded (it is a link then), and
  // when the bar narrows (the panels beside it settle after a reload).
  const activeLoaded = docs.some((doc) => doc.id === activeId)
  useEffect(() => {
    const list = listRef.current
    if (!activeLoaded || list === null) return
    const reveal = () =>
      list
        .querySelector('[aria-current="page"]')
        ?.scrollIntoView({ block: "nearest", inline: "nearest" })
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(list)
    return () => observer.disconnect()
  }, [activeId, activeLoaded])
  return (
    <div
      data-tab-bar=""
      data-focused={focused ? "" : undefined}
      className="flex h-10 shrink-0 items-end gap-1 border-b border-hairline bg-recessed px-1.5 print:hidden"
    >
      {start !== undefined && <div className="flex h-full items-center gap-0.5">{start}</div>}
      <nav aria-label={label} className="min-w-0 flex-1">
        <ul
          ref={listRef}
          className="flex min-w-0 items-end gap-0.5 overflow-x-auto [scrollbar-width:none]"
        >
          {tabs.map((tab, index) => {
            const node = docs.find((doc) => doc.id === tab.id)
            const active = tab.id === activeId
            const isPinned = pinned.has(tab.id)
            const title = node?.title || t`Untitled`
            const link = (
              <Link
                aria-current={active ? "page" : undefined}
                to={hrefFor(tab)}
                draggable
                title={title}
                onAuxClick={(event) => {
                  // Middle-click closes the tab, as in Obsidian and browsers.
                  if (event.button !== 1 || isPinned) return
                  event.preventDefault()
                  onClose(tab.id)
                }}
                onClick={(event) => {
                  if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) return
                  event.preventDefault()
                  onActivate(tab)
                }}
                onDragStart={(event) => {
                  event.dataTransfer.setData(TAB_DRAG_TYPE, tab.id)
                  event.dataTransfer.effectAllowed = "move"
                  onDragChange(true)
                }}
                onDragEnd={() => onDragChange(false)}
                onDragOver={(event) => {
                  if (acceptsTab(event)) event.preventDefault()
                }}
                onDrop={(event) => {
                  const id = event.dataTransfer.getData(TAB_DRAG_TYPE)
                  onDragChange(false)
                  event.stopPropagation()
                  if (id === "" || id === tab.id) return
                  event.preventDefault()
                  onDropTab(id as DocId, index)
                }}
                className="flex min-w-0 flex-1 items-center gap-1.5 truncate py-1.5 ps-2.5 pe-1 text-[13px] focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none focus-visible:ring-inset"
              >
                <FileText aria-hidden="true" className="size-3.5 shrink-0 opacity-70" />
                <span className="truncate">{title}</span>
              </Link>
            )
            return (
              <li
                key={tab.id}
                className={`group relative flex h-8 shrink items-center rounded-t-md ${isPinned ? "w-auto max-w-40 min-w-24" : "w-44 max-w-56 min-w-32"} ${
                  active
                    ? "bg-surface text-fg-strong shadow-[0_-1px_0_var(--hairline),1px_0_0_var(--hairline),-1px_0_0_var(--hairline)]"
                    : "text-fg-muted hover:bg-tint/60 hover:text-fg"
                }`}
              >
                {node === undefined ? (
                  link
                ) : (
                  <EntityContextMenu
                    target={{
                      kind: "doc",
                      doc: node,
                      projectKey: tab.projectKey ?? undefined,
                      onCloseTab: isPinned ? undefined : () => onClose(tab.id),
                      onCloseOthers: tabs.length > 1 ? () => onCloseOthers(tab.id) : undefined,
                      onTogglePin: () => onTogglePin(tab.id),
                      pinned: isPinned,
                      onToggleBookmark: () => onToggleBookmark(node),
                      bookmarked: bookmarked.has(tab.id),
                      onOpenSide: onOpenSide === undefined ? undefined : () => onOpenSide(tab.id),
                      onOpenBelow:
                        onOpenBelow === undefined ? undefined : () => onOpenBelow(tab.id),
                      onReveal: () => onReveal(tab.id),
                    }}
                  >
                    {link}
                  </EntityContextMenu>
                )}
                {isPinned ? (
                  <button
                    type="button"
                    aria-label={t`Unpin ${title}`}
                    onClick={() => onTogglePin(tab.id)}
                    className="me-1 inline-flex size-6 shrink-0 items-center justify-center rounded text-fg-muted hover:bg-tint focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none pointer-coarse:size-11"
                  >
                    <Pin aria-hidden="true" className="size-3" />
                  </button>
                ) : (
                  <button
                    type="button"
                    aria-label={t`Close ${title}`}
                    onClick={() => onClose(tab.id)}
                    className={`me-1 inline-flex size-6 shrink-0 items-center justify-center rounded text-fg-muted hover:bg-tint focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none pointer-coarse:size-11 pointer-coarse:opacity-100 ${active ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"}`}
                  >
                    <X aria-hidden="true" className="size-3.5" />
                  </button>
                )}
              </li>
            )
          })}
          <li className="flex h-8 items-center">
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t`New tab`}
                    onClick={onNewTab}
                    // A tab dropped here goes to the end of this group.
                    onDragOver={(event) => {
                      if (acceptsTab(event)) event.preventDefault()
                    }}
                    onDrop={(event) => {
                      const id = event.dataTransfer.getData(TAB_DRAG_TYPE)
                      onDragChange(false)
                      if (id === "") return
                      event.preventDefault()
                      onDropTab(id as DocId, tabs.length)
                    }}
                    className="text-fg-muted"
                  />
                }
              >
                <Plus aria-hidden="true" />
              </TooltipTrigger>
              <TooltipContent>{t`New tab`}</TooltipContent>
            </Tooltip>
          </li>
        </ul>
      </nav>
      {end !== undefined && <div className="flex h-full items-center gap-0.5">{end}</div>}
    </div>
  )
}
