/**
 * The quick switcher (Ctrl/⌘ O), as Obsidian's: find a doc by title, alias or heading;
 * `engineering/` narrows to that folder's docs; Enter opens in the current tab, Ctrl/⌘ Enter in a
 * new one; a name nothing matches is offered as a new doc, blank or from a template, and
 * `project/Name` as a new doc in that project.
 */
import type { DocSwitchHit } from "@audit/domain/docs/schema"
import type { ProjectSummary } from "@audit/domain/projects/schema"
import { TEMPLATES, type Template } from "@audit/editor/templates"
import { Dialog } from "@audit/kit/dialog"
import { cx, item, kbd } from "@audit/kit/recipes.ts"
import { filterSwitcherHits, parseSwitcherQuery, pathLabel } from "@audit/web-core/docs/folder-path"
import { quickSwitcherOpen, setQuickSwitcherOpen } from "@audit/web-core/docs/quick-switcher"
import { docSwitchQuery } from "@audit/web-core/search"
import { modKey } from "@audit/web-core/platform"
import { projectsQuery } from "@audit/web-core/queries"
import { t } from "@lingui/core/macro"
import FilePlus from "lucide-solid/icons/file-plus"
import FileText from "lucide-solid/icons/file-text"
import LayoutTemplate from "lucide-solid/icons/layout-template"
import Hash from "lucide-solid/icons/hash"
import { createEffect, createMemo, createSignal, createUniqueId, For, on, Show } from "solid-js"
import { useTypedQuery } from "../lib/query-signal.ts"
import { fromStore } from "../lib/reactive.ts"
import { projectName, templateLabel } from "./workspace-create.ts"

/** A new doc the switcher asks for. */
export interface CreateRequest {
  readonly title: string
  readonly newTab: boolean
  readonly template?: Template["id"]
  readonly project?: ProjectSummary
}

export interface QuickSwitcherProps {
  readonly open: (hit: DocSwitchHit, newTab: boolean) => void
  /** Creates a doc and opens it; absent for someone who may write nowhere. */
  readonly create?: (request: CreateRequest) => void
  /** The person may add docs where the switcher was opened. */
  readonly canCreateHere: boolean
  /** Other projects the person may add docs to. */
  readonly projects: () => ReadonlyArray<ProjectSummary>
}

type CreateRow = {
  readonly kind: "create"
  readonly title: string
  readonly template?: Template["id"]
  readonly project?: ProjectSummary
}

type Row = { readonly kind: "hit"; readonly hit: DocSwitchHit } | CreateRow

/** The label of a row that creates a doc. */
const createLabel = (row: CreateRow): string =>
  row.project !== undefined
    ? t`New doc “${row.title}” in ${projectName(row.project)}`
    : row.template !== undefined
      ? t`New doc “${row.title}” from ${templateLabel(row.template)}`
      : t`Create doc “${row.title}”`

export const QuickSwitcher = (props: QuickSwitcherProps) => {
  const open = fromStore(quickSwitcherOpen)
  const [query, setQuery] = createSignal("")
  const [debounced, setDebounced] = createSignal("")
  const [active, setActive] = createSignal(0)
  const id = createUniqueId()
  let timer: ReturnType<typeof setTimeout> | undefined
  createEffect(
    on(query, (value) => {
      clearTimeout(timer)
      timer = setTimeout(() => setDebounced(value), 120)
    }),
  )
  createEffect(
    on(open, (isOpen) => {
      if (isOpen) return
      setQuery("")
      setDebounced("")
      setActive(0)
    }),
  )
  const parsed = createMemo(() => parseSwitcherQuery(debounced()))
  // Keyed by what is typed: never suspends, so the boundary above never takes the docs away.
  const hits = useTypedQuery(() => ({ ...docSwitchQuery(parsed().text), enabled: open() }))
  const projects = useTypedQuery(() => ({ ...projectsQuery, enabled: open() }))
  /** Where a doc is: its project (docs of the same name in two projects), then its folders. */
  const placeOf = (hit: DocSwitchHit): string =>
    [
      projects.data?.find((project) => project.id === hit.projectId)?.name ?? null,
      hit.folderPath.length > 0 ? pathLabel(hit.folderPath) : null,
    ]
      .filter((part) => part !== null)
      .join(" / ")
  const rows = createMemo((): ReadonlyArray<Row> => {
    const found = filterSwitcherHits(parsed(), hits.data ?? [])
      // A doc's first heading is most often its title again: listed once.
      .filter(
        (hit) =>
          hit.match !== "heading" ||
          hit.text.trim().toLocaleLowerCase() !== hit.title.trim().toLocaleLowerCase(),
      )
      .map((hit): Row => ({ kind: "hit", hit }))
    const title = query().trim()
    const exact = (hits.data ?? []).some(
      (hit) => hit.match === "title" && hit.title.toLocaleLowerCase() === title.toLocaleLowerCase(),
    )
    return [...found, ...(exact ? [] : createRows(title))]
  })
  createEffect(on(rows, () => setActive(0)))

  /** New docs a typed name offers: here, blank or from a template; `project/Name` in a project. */
  function createRows(title: string): ReadonlyArray<Row> {
    if (props.create === undefined || title === "") return []
    const slash = title.indexOf("/")
    if (slash > 0) {
      const where = title.slice(0, slash).trim().toLocaleLowerCase()
      const name = title.slice(slash + 1).trim()
      const project = props
        .projects()
        .find(
          (candidate) =>
            candidate.slug?.toLocaleLowerCase() === where ||
            candidate.name?.toLocaleLowerCase() === where,
        )
      return project === undefined || name === "" || name.includes("/")
        ? []
        : [{ kind: "create", title: name, project }]
    }
    if (!props.canCreateHere) return []
    return [
      { kind: "create", title },
      ...TEMPLATES.map((template): Row => ({ kind: "create", title, template: template.id })),
    ]
  }

  const choose = (row: Row | undefined, newTab: boolean) => {
    if (row === undefined) return
    setQuickSwitcherOpen(false)
    if (row.kind === "hit") props.open(row.hit, newTab)
    else
      props.create?.({
        title: row.title,
        newTab,
        ...(row.template === undefined ? {} : { template: row.template }),
        ...(row.project === undefined ? {} : { project: row.project }),
      })
  }

  const onKeyDown = (event: KeyboardEvent) => {
    const count = rows().length
    switch (event.key) {
      case "ArrowDown":
        setActive((index) => (count === 0 ? 0 : (index + 1) % count))
        break
      case "ArrowUp":
        setActive((index) => (count === 0 ? 0 : (index - 1 + count) % count))
        break
      case "Enter":
        // A query still being typed: its own answer decides, not the previous one.
        if (query() !== debounced()) {
          clearTimeout(timer)
          setDebounced(query())
          const newTab = event.ctrlKey || event.metaKey
          const wait = () => {
            if (hits.isFetching) requestAnimationFrame(wait)
            else choose(rows()[active()], newTab)
          }
          requestAnimationFrame(wait)
        } else if (hits.isFetching && rows().every((row) => row.kind === "create")) {
          const newTab = event.ctrlKey || event.metaKey
          const wait = () => {
            if (hits.isFetching) requestAnimationFrame(wait)
            else choose(rows()[active()], newTab)
          }
          requestAnimationFrame(wait)
        } else choose(rows()[active()], event.ctrlKey || event.metaKey)
        break
      // The dialog takes an Escape on an expanded combobox for its list's: this list is the
      // dialog's whole content, so Escape closes the switcher.
      case "Escape":
        setQuickSwitcherOpen(false)
        break
      default:
        return
    }
    event.preventDefault()
  }

  return (
    <Dialog
      open={open()}
      onOpenChange={setQuickSwitcherOpen}
      title={<span class="sr-only">{t`Quick switcher`}</span>}
      size="lg"
      closeButton={false}
      // A search, not a draft: Escape or a click outside closes without asking.
      keepsDraft
    >
      <div class="-mx-2 -mt-2 flex flex-col">
        <input
          role="combobox"
          aria-label={t`Find a doc`}
          aria-expanded="true"
          aria-controls={id}
          aria-autocomplete="list"
          aria-activedescendant={rows().length > 0 ? `${id}-${active()}` : undefined}
          placeholder={t`Find or create a doc…`}
          class="h-11 w-full rounded-lg bg-transparent px-3 text-lg text-fg outline-none placeholder:text-fg-placeholder"
          value={query()}
          onInput={(event) => setQuery(event.currentTarget.value)}
          onKeyDown={onKeyDown}
          autofocus
          ref={(element) => requestAnimationFrame(() => element.focus())}
        />
        <div
          id={id}
          role="listbox"
          aria-label={t`Docs`}
          class="mt-1 max-h-96 overflow-y-auto border-t border-hairline pt-1"
        >
          <For each={rows()}>
            {(row, index) => (
              <div
                id={`${id}-${index()}`}
                tabIndex={-1}
                role="option"
                aria-selected={active() === index()}
                aria-label={row.kind === "create" ? createLabel(row) : undefined}
                data-highlighted={active() === index() ? "" : undefined}
                // The pointer's row lighter than the chosen one: two rows looked chosen.
                class={cx(item, "cursor-pointer not-data-highlighted:hover:bg-tint/50!")}
                onPointerMove={() => setActive(index())}
                onClick={(event) => choose(row, event.ctrlKey || event.metaKey)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") choose(row, event.ctrlKey || event.metaKey)
                }}
              >
                <Show
                  when={row.kind === "hit" ? row.hit : undefined}
                  fallback={
                    <>
                      {row.kind === "create" && row.template !== undefined ? (
                        <LayoutTemplate
                          size={16}
                          aria-hidden="true"
                          class="shrink-0 text-fg-subtle"
                        />
                      ) : (
                        <FilePlus size={16} aria-hidden="true" class="shrink-0 text-fg-subtle" />
                      )}
                      <span class="truncate" dir="auto">
                        {row.kind === "create" ? createLabel(row) : ""}
                      </span>
                    </>
                  }
                >
                  {(hit) => (
                    <>
                      {hit().match === "heading" ? (
                        <Hash size={16} aria-hidden="true" class="shrink-0 text-fg-subtle" />
                      ) : (
                        <FileText size={16} aria-hidden="true" class="shrink-0 text-fg-subtle" />
                      )}
                      <span class="flex min-w-0 flex-1 flex-col">
                        <span class="truncate">
                          {hit().match === "title" ? hit().title : `${hit().title} › ${hit().text}`}
                        </span>
                        <Show when={placeOf(hit())}>
                          {(place) => (
                            <span class="truncate text-xs text-fg-subtle">{place()}</span>
                          )}
                        </Show>
                      </span>
                    </>
                  )}
                </Show>
              </div>
            )}
          </For>
          <Show when={rows().length === 0}>
            <p class="px-3 py-6 text-center text-sm text-fg-subtle">
              {hits.isFetching ? t`Searching…` : t`No docs found.`}
            </p>
          </Show>
        </div>
        <p class="flex flex-wrap gap-x-4 gap-y-1 border-t border-hairline px-3 pt-2 text-xs text-fg-subtle max-sm:hidden">
          <span>
            <kbd class={kbd}>↵</kbd> {t`open`}
          </span>
          <span>
            <kbd class={kbd}>{modKey()}</kbd> <kbd class={kbd}>↵</kbd> {t`open in new tab`}
          </span>
          <span>
            <kbd class={kbd}>/</kbd> {t`narrow to a folder`}
          </span>
        </p>
      </div>
    </Dialog>
  )
}
