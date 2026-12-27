/**
 * "Move to…", as Obsidian's: a search over every folder the items may go to (path terms in order,
 * `eng/plans`), arrows and Enter to pick. The list draws only the rows in view, so a vault with
 * thousands of folders opens as fast as one with three.
 */
import type { EntityId } from "@audit/domain/ids"
import { Dialog } from "@audit/kit/dialog"
import { cx, item } from "@audit/kit/recipes.ts"
import { createVirtualRows } from "@audit/kit/virtualizer.ts"
import type { MovePlan } from "@audit/web-core/docs/tree-edits"
import { moveTargets, outermost, type ExplorerTree } from "@audit/web-core/docs/tree"
import { plural, t } from "@lingui/core/macro"
import Folder from "lucide-solid/icons/folder"
import FolderRoot from "lucide-solid/icons/folder-root"
import { createEffect, createMemo, createSignal, createUniqueId, For, on, Show } from "solid-js"

const ROW = 44

export interface MoveDialogProps {
  /** The items to move; the dialog is open while there are some. */
  readonly ids: ReadonlyArray<string> | undefined
  readonly tree: ExplorerTree | undefined
  readonly scope: EntityId
  readonly scopeTitle: string
  readonly onMove: (plan: MovePlan) => void
  readonly onClose: () => void
}

export const MoveDialog = (props: MoveDialogProps) => {
  const [query, setQuery] = createSignal("")
  const [active, setActive] = createSignal(0)
  const id = createUniqueId()
  const moving = createMemo(() =>
    props.tree === undefined || props.ids === undefined ? [] : outermost(props.tree, props.ids),
  )
  // Where the items are now is no place to move them to.
  const here = createMemo(() => {
    const parents = new Set(moving().map((one) => props.tree?.items.get(one)?.node.parentId))
    return parents.size === 1 ? [...parents][0] : undefined
  })
  const options = createMemo(() =>
    props.tree === undefined
      ? []
      : moveTargets(props.tree, moving(), props.scope, props.scopeTitle, query()).filter(
          (option) => option.id !== here(),
        ),
  )
  createEffect(on(options, () => setActive(0)))
  createEffect(
    on(
      () => props.ids,
      () => setQuery(""),
    ),
  )

  const [scroller, setScroller] = createSignal<HTMLDivElement>()
  const virtual = createVirtualRows<HTMLDivElement>({
    get count() {
      return options().length
    },
    getScrollElement: () => scroller() ?? null,
    estimateSize: () => ROW,
    overscan: 8,
  })

  const choose = (index: number) => {
    const option = options()[index]
    if (option === undefined) return
    props.onMove({ ids: moving() as ReadonlyArray<EntityId>, parentId: option.id })
    props.onClose()
  }

  const step = (by: number) => {
    const count = options().length
    if (count === 0) return
    const next = Math.min(count - 1, Math.max(0, active() + by))
    setActive(next)
    virtual.instance.scrollToIndex(next, { align: "auto" })
  }

  const onKeyDown = (event: KeyboardEvent) => {
    switch (event.key) {
      case "ArrowDown":
        step(1)
        break
      case "ArrowUp":
        step(-1)
        break
      case "PageDown":
        step(8)
        break
      case "PageUp":
        step(-8)
        break
      case "Enter":
        choose(active())
        break
      default:
        return
    }
    event.preventDefault()
  }

  return (
    <Dialog
      open={props.ids !== undefined}
      onOpenChange={(open) => {
        if (!open) props.onClose()
      }}
      title={plural(moving().length, { one: "Move # item to…", other: "Move # items to…" })}
      size="md"
    >
      <div class="flex flex-col gap-2">
        <input
          role="combobox"
          data-autofocus=""
          aria-label={t`Find a folder`}
          aria-expanded="true"
          aria-controls={id}
          aria-autocomplete="list"
          aria-activedescendant={options().length > 0 ? `${id}-${active()}` : undefined}
          placeholder={t`Type a folder name or path…`}
          class="h-10 w-full rounded-lg bg-transparent px-3 text-base text-fg ring-1 ring-line outline-none placeholder:text-fg-placeholder focus-visible:ring-2 focus-visible:ring-focus"
          value={query()}
          onInput={(event) => setQuery(event.currentTarget.value)}
          onKeyDown={onKeyDown}
        />
        <div ref={setScroller} class="h-80 overflow-y-auto">
          <div
            id={id}
            role="listbox"
            aria-label={t`Folders`}
            class="relative w-full"
            style={{ height: `${options().length * ROW}px` }}
          >
            <For each={virtual.rows()}>
              {(row) => (
                <Show when={options()[row.index]}>
                  {(option) => (
                    <div
                      id={`${id}-${row.index}`}
                      role="option"
                      tabIndex={-1}
                      aria-selected={active() === row.index}
                      data-highlighted={active() === row.index ? "" : undefined}
                      class={cx(item, "absolute inset-x-0 cursor-pointer")}
                      style={{ top: `${row.index * ROW}px`, height: `${ROW}px` }}
                      onPointerMove={() => setActive(row.index)}
                      onClick={() => choose(row.index)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") choose(row.index)
                      }}
                    >
                      {option().id === props.scope ? (
                        <FolderRoot size={16} aria-hidden="true" class="shrink-0 text-fg-subtle" />
                      ) : (
                        <Folder size={16} aria-hidden="true" class="shrink-0 text-fg-subtle" />
                      )}
                      <span class="flex min-w-0 flex-1 flex-col">
                        <span class="truncate">{option().title}</span>
                        <Show when={option().path.length > 0}>
                          <span class="truncate text-xs text-fg-subtle">
                            {option().path.join(" / ")}
                          </span>
                        </Show>
                      </span>
                    </div>
                  )}
                </Show>
              )}
            </For>
          </div>
          <Show when={options().length === 0}>
            <p class="px-3 py-6 text-center text-sm text-fg-subtle">{t`No folder matches.`}</p>
          </Show>
        </div>
      </div>
    </Dialog>
  )
}
