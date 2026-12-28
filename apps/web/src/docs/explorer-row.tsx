/**
 * One row of the explorer's tree: its chevron, icon and name (or the rename field), its lock when
 * restricted and its "…" button. Each row reads only its own state, so a change redraws one row.
 */
import { cx, navIcon, navRow } from "@audit/kit/recipes.ts"
import type { DropPlacement, TreeSelection } from "@audit/web-core/docs/explorer-keys"
import type { ExplorerItem, TreeRow } from "@audit/web-core/docs/tree"
import { docHref, folderHref } from "@audit/web-core/entity-links"
import { t } from "@lingui/core/macro"
import ChevronRight from "lucide-solid/icons/chevron-right"
import Ellipsis from "lucide-solid/icons/ellipsis"
import FileText from "lucide-solid/icons/file-text"
import Folder from "lucide-solid/icons/folder"
import FolderOpen from "lucide-solid/icons/folder-open"
import Lock from "lucide-solid/icons/lock"
import { Show, type Accessor } from "solid-js"
import { Dynamic } from "solid-js/web"
import type { OpenMode } from "./explorer.tsx"
import { KeptEnd } from "./kept-end.tsx"

/** What every row shares: the tree's state and what a row may ask of it. */
export interface RowContext {
  readonly rows: Accessor<ReadonlyArray<TreeRow>>
  readonly projectSlug: string | null
  readonly rowHeight: Accessor<number>
  readonly selection: Accessor<TreeSelection>
  readonly setSelection: (selection: TreeSelection) => void
  readonly renaming: Accessor<string | undefined>
  readonly dragging: Accessor<ReadonlyArray<string> | undefined>
  readonly drop: Accessor<{ id: string; placement: DropPlacement } | undefined>
  readonly isTabStop: (id: string) => boolean
  readonly isCurrent: (id: string) => boolean
  readonly isDropTarget: (id: string) => boolean
  readonly onClick: (event: MouseEvent, row: TreeRow) => void
  readonly open: (item: ExplorerItem, mode: OpenMode) => void
  readonly finishRename: (item: ExplorerItem, title: string | null) => void
  readonly openMenu: (id: string, anchor: HTMLElement, fromKeyboard: boolean) => void
}

export const ExplorerRow = (props: { index: number; context: RowContext }) => {
  const context = props.context
  // The row last at this place, so a row on its way out (the list just shrank) still reads one.
  let last: TreeRow | undefined
  const current = () => {
    const row = context.rows()[props.index]
    if (row !== undefined) last = row
    return last!
  }
  const id = () => current().item.id
  const item = () => current().item
  const title = () => item().node.title
  const selected = () => context.selection().selected.has(id())
  const href = () =>
    item().kind === "doc"
      ? docHref(id(), context.projectSlug)
      : folderHref(id(), context.projectSlug)
  const glyph = () =>
    item().kind === "folder" ? (current().expanded ? FolderOpen : Folder) : FileText
  return (
    <Show when={context.rows()[props.index]}>
      <div
        role="treeitem"
        data-row-id={id()}
        aria-label={title()}
        aria-level={current().depth + 1}
        aria-setsize={current().siblings}
        aria-posinset={current().position}
        aria-expanded={current().expandable ? current().expanded : undefined}
        aria-selected={selected()}
        aria-current={context.isCurrent(id()) ? "page" : undefined}
        tabIndex={context.isTabStop(id()) ? 0 : -1}
        data-active={selected() || undefined}
        class={cx(
          navRow,
          "absolute inset-x-0 gap-1.5! pe-1! select-none",
          context.dragging()?.includes(id()) === true && "opacity-50",
          context.isDropTarget(id()) &&
            (context.drop()?.placement === "inside"
              ? "bg-tint ring-2 ring-inset ring-focus"
              : context.drop()?.placement === "before"
                ? "shadow-[inset_0_2px_0_var(--color-focus)]"
                : "shadow-[inset_0_-2px_0_var(--color-focus)]"),
        )}
        style={{
          top: `${props.index * context.rowHeight()}px`,
          height: `${context.rowHeight()}px`,
          // A narrow step, as in Obsidian: a name eight folders deep keeps room to be read.
          "padding-inline-start": `${6 + current().depth * 10}px`,
        }}
        onFocus={(event) => {
          if (event.target !== event.currentTarget || context.selection().focus === id()) return
          context.setSelection({ ...context.selection(), focus: id() })
        }}
      >
        <span class="flex size-4 shrink-0 items-center justify-center" aria-hidden="true">
          <Show when={current().expandable}>
            <ChevronRight
              size={14}
              class={cx(
                "opacity-50 motion-safe:transition-transform",
                current().expanded && "rotate-90",
              )}
            />
          </Show>
        </span>
        <Dynamic component={glyph()} size={16} aria-hidden="true" class={navIcon} />
        <Show
          when={context.renaming() === id()}
          fallback={
            <a
              href={href()}
              tabIndex={-1}
              draggable={false}
              dir="auto"
              title={title()}
              class="flex min-w-0 flex-1 outline-none"
              onClick={(event) => context.onClick(event, current())}
              onAuxClick={(event) => {
                if (event.button !== 1) return
                event.preventDefault()
                context.open(item(), "new-tab")
              }}
            >
              <KeptEnd text={title()} />
            </a>
          }
        >
          <input
            aria-label={item().kind === "folder" ? t`Rename folder` : t`Rename doc`}
            value={title()}
            dir="auto"
            class="min-w-0 flex-1 rounded-sm bg-surface px-1 text-sm ring-1 ring-focus outline-none"
            ref={(input) =>
              requestAnimationFrame(() => {
                input.focus()
                input.select()
              })
            }
            onKeyDown={(event) => {
              event.stopPropagation()
              if (event.key === "Enter") {
                event.preventDefault()
                context.finishRename(item(), event.currentTarget.value)
              } else if (event.key === "Escape") {
                event.preventDefault()
                context.finishRename(item(), null)
              }
            }}
            onBlur={(event) => {
              if (context.renaming() === id())
                context.finishRename(item(), event.currentTarget.value)
            }}
          />
        </Show>
        <Show when={item().node.restricted}>
          <Lock size={12} class="shrink-0 text-fg-subtle" aria-label={t`Restricted`} />
        </Show>
        <button
          type="button"
          tabIndex={-1}
          aria-label={t`Actions for ${title()}`}
          class="absolute end-1 top-1/2 flex size-6 -translate-y-1/2 items-center justify-center rounded-md bg-tint text-fg-subtle opacity-0 group-hover/nav:opacity-100 hover:bg-fill focus-visible:opacity-100 pointer-coarse:static pointer-coarse:size-9 pointer-coarse:translate-y-0 pointer-coarse:bg-transparent pointer-coarse:opacity-100"
          onClick={(event) => context.openMenu(id(), event.currentTarget, event.detail === 0)}
        >
          <Ellipsis size={16} aria-hidden="true" />
        </button>
      </div>
    </Show>
  )
}
