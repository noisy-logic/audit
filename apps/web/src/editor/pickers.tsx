/**
 * The editor's caret menus: `/` commands, `@` mentions, `[[` links, `![[` embeds and `#` tags (and
 * a project's tasks by number). Focus stays in the text: the arrows move the highlight, Enter or Tab
 * chooses, Escape closes, and the editor names the open list and its highlighted option
 * (`aria-activedescendant`), so a screen reader reads each option the keys reach. The rows come from
 * web-core (`picker-rows`); this file asks their queries and draws them.
 */
import type { DocAnchor } from "@audit/domain/docs/schema"
import type { DocId, ProjectId } from "@audit/domain/ids"
import type { SearchHit } from "@audit/domain/search/schema"
import { extractAnchors } from "@audit/editor/links"
import { cx, item, popup } from "@audit/kit/recipes.ts"
import { announce } from "@audit/web-core/announce"
import { anchorsQuery } from "@audit/web-core/docs/queries"
import { parseWikilinkQuery, pickerScope } from "@audit/web-core/docs/wikilink-query"
import { EmbedPicker } from "@audit/web-core/editor/embed-picker"
import {
  MentionPicker,
  WikilinkPicker,
  type MentionItem,
  type MentionType,
  type PickerExtension,
  type WikilinkItem,
} from "@audit/web-core/editor/mention-picker"
import {
  activeRow,
  hashTaskFilter,
  mentionFilter,
  mentionRows,
  mentionTabType,
  MENTION_TABS,
  projectRows,
  scopedFilter,
  scopeRow,
  TagPicker,
  tagRows,
  wikilinkRows,
  wikilinkSearch,
  anchorTargetOf,
  type MentionRow,
  type MentionTab,
  type WikilinkRow,
  type WikilinkRowKind,
} from "@audit/web-core/editor/picker-rows"
import {
  chooseWikilinkRow,
  createPickerSession,
  linkSuggestionListbox,
  mentionKey,
  rowKey,
  wikilinkKey,
  type PickerSession,
} from "@audit/web-core/editor/picker-session"
import { measurePopup } from "@audit/web-core/editor/popup-position"
import type { SlashItem, SlashState } from "@audit/web-core/editor/slash"
import { projectAtQuery, projectsQuery } from "@audit/web-core/queries"
import { docSwitchQuery, quickFindQuery, searchResultsQuery } from "@audit/web-core/search"
import { tagSuggestQuery } from "@audit/web-core/tags/queries"
import { plural, t } from "@lingui/core/macro"
import type { Editor } from "@tiptap/core"
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  on,
  onCleanup,
  Show,
  type Accessor,
  type JSX,
} from "solid-js"
import { Portal } from "solid-js/web"
import { useTypedQuery } from "../lib/query-signal.ts"
import { fromStore } from "../lib/reactive.ts"

/**
 * A list under (or above) the caret, in a portal. The editor keeps focus and owns the keys; the
 * list only shows the rows and takes clicks.
 */
const CaretList = (props: {
  readonly id: string
  readonly rect: DOMRect | null
  readonly label: string
  readonly count: number
  readonly active: number
  readonly busy: boolean
  readonly empty: string | null
  readonly header?: JSX.Element
  readonly class?: string
  readonly children: JSX.Element
}) => {
  let element: HTMLDivElement | undefined
  createEffect(() => {
    const rect = props.rect
    void props.count
    if (rect === null || element === undefined) return
    const placement = measurePopup(rect, element)
    element.style.top = `${placement.top}px`
    element.style.left = `${placement.left}px`
  })
  // The editor names the list and its highlighted option while it shows.
  createEffect(() => {
    const active = props.count === 0 ? null : `${props.id}-${props.active}`
    onCleanup(linkSuggestionListbox(props.id, active))
    if (active !== null) document.getElementById(active)?.scrollIntoView({ block: "nearest" })
  })
  createEffect(
    on(
      () => (props.busy ? null : props.count),
      (count) => {
        if (count !== null)
          announce(plural(count, { 0: "No matches", one: "# result", other: "# results" }))
      },
    ),
  )
  return (
    <Portal>
      <div
        ref={(node) => (element = node)}
        class={cx(popup, "fixed flex flex-col", props.class ?? "w-80")}
        style={{ "max-width": "calc(100vw - 1rem)" }}
      >
        {props.header}
        <div
          id={props.id}
          role="listbox"
          aria-label={props.label}
          aria-busy={props.busy ? "true" : undefined}
          class="min-h-0 flex-1 overflow-y-auto"
        >
          {props.children}
        </div>
        <Show when={props.count === 0 && props.empty !== null}>
          <p class="px-2 py-1.5 text-sm text-fg-subtle">
            {props.busy ? t`Searching…` : props.empty}
          </p>
        </Show>
      </div>
    </Portal>
  )
}

/** One option of a caret list: reached by the keys from the editor, chosen by click too. */
const Option = (props: {
  readonly listId: string
  readonly index: number
  readonly active: boolean
  readonly onChoose: () => void
  readonly onHover: () => void
  readonly children: JSX.Element
}) => (
  // Options are reached from the editor (aria-activedescendant): they take neither focus nor keys.
  // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/interactive-supports-focus
  <div
    id={`${props.listId}-${props.index}`}
    role="option"
    aria-selected={props.active}
    data-highlighted={props.active ? "" : undefined}
    class={cx(item, "justify-between")}
    onMouseDown={(event) => event.preventDefault()}
    onPointerMove={() => props.onHover()}
    onClick={() => props.onChoose()}
  >
    {props.children}
  </div>
)

const Detail = (props: { readonly children: JSX.Element }) => (
  <span class="shrink-0 text-xs text-fg-subtle">{props.children}</span>
)

// --- `/` ------------------------------------------------------------------------------------

/** The `/` menu: every command whose title or keyword matches, the highlighted one kept in view. */
export const SlashMenu = (props: { readonly state: SlashState | null }) => {
  const id = createUniqueId()
  return (
    <Show
      when={
        props.state !== null &&
        props.state.rect !== null &&
        !(props.state.loading && props.state.items.length === 0) &&
        props.state
      }
    >
      {(state) => (
        <CaretList
          id={id}
          rect={state().rect}
          label={t`Insert block`}
          count={state().items.length}
          active={state().index}
          busy={false}
          empty={t`No matches`}
          class="w-64"
        >
          <For each={state().items}>
            {(entry: SlashItem, index) => (
              <Option
                listId={id}
                index={index()}
                active={index() === state().index}
                onHover={() => undefined}
                onChoose={() => state().select(entry)}
              >
                <span class="truncate">{entry.title}</span>
              </Option>
            )}
          </For>
        </CaretList>
      )}
    </Show>
  )
}

// --- Shared queries ---------------------------------------------------------------------------

const NO_HITS: ReadonlyArray<SearchHit> = []

/** The project a scoped query names (`engineering/…`, `engineering#…`), once the server found it. */
const useScopedProject = (open: Accessor<boolean>, query: Accessor<string>) => {
  const scope = () => pickerScope(query())
  const at = useTypedQuery(() => ({
    ...projectAtQuery(scope()?.slug ?? ""),
    enabled: open() && scope() !== null,
  }))
  return {
    scope,
    /** The project and its address, when the query names one that exists. */
    found: () => {
      const named = scope()
      const address = at.data
      return named === null || address === undefined || address.slug !== named.slug ? null : address
    },
  }
}

// --- `@` --------------------------------------------------------------------------------------

/** The `@` picker of one editor: its extension, and the menu to draw beside the editor. */
export const createMentionPicker = (within: Accessor<string | null>) => {
  const session = createPickerSession(MentionPicker, { resetOnTrigger: false })
  const trigger = fromStore(session.trigger)
  const index = fromStore(session.index)
  const [tab, setTab] = createSignal<MentionTab>("all")
  const open = () => trigger() !== null
  const query = () => trigger()?.query.trim() ?? ""
  const project = useScopedProject(open, query)
  const type = (): MentionType | null => mentionTabType(tab())
  const filter = () => {
    const named = project.scope()
    const found = project.found()
    if (named !== null && found !== null) return scopedFilter(named, found.projectId, type())
    return type() === null ? null : mentionFilter(query(), type())
  }
  const quick = useTypedQuery(() => ({
    ...quickFindQuery(query()),
    enabled: open() && filter() === null,
  }))
  const typed = useTypedQuery(() => ({
    ...searchResultsQuery(filter() ?? { q: "" }),
    enabled: open() && filter() !== null,
  }))
  const rows = (): ReadonlyArray<MentionRow> =>
    mentionRows(
      filter() === null ? (quick.data ?? NO_HITS) : (typed.data?.hits ?? NO_HITS),
      within(),
    )
  const active = () => activeRow(index(), rows().length)
  const choose = (row: MentionItem) =>
    session.trigger.get()?.insert({ id: row.id, type: row.type, label: row.label })
  const selectTab = (next: MentionTab) => {
    setTab(next)
    announce(TAB_NAMES()[next])
  }
  session.setKeyHandler((event) =>
    mentionKey(
      event,
      session,
      { tab: tab(), active: active(), rows: rows() },
      { selectTab, choose },
    ),
  )
  const Menu = () => {
    const id = createUniqueId()
    return (
      <Show when={trigger()}>
        {(open) => (
          <CaretList
            id={id}
            rect={open().rect}
            label={t`Mention`}
            // Wide enough for its seven type tabs on one row, and for long names.
            class="w-96"
            count={rows().length}
            active={active()}
            busy={filter() === null ? quick.isFetching : typed.isFetching}
            empty={t`No matches`}
            header={
              <div
                role="tablist"
                aria-label={t`Mention type`}
                class="mb-1 flex gap-0.5 overflow-x-auto border-b border-hairline pb-1.5"
              >
                <For each={MENTION_TABS}>
                  {(name) => (
                    <button
                      type="button"
                      role="tab"
                      tabIndex={-1}
                      aria-selected={tab() === name}
                      class={cx(
                        "h-6.5 shrink-0 rounded-md px-2 text-xs",
                        tab() === name
                          ? "bg-tint font-medium text-fg-strong"
                          : "text-fg-subtle hover:bg-tint",
                      )}
                      onMouseDown={(event) => {
                        event.preventDefault()
                        selectTab(name)
                        session.index.set(0)
                      }}
                    >
                      {TAB_NAMES()[name]}
                    </button>
                  )}
                </For>
              </div>
            }
          >
            <For each={rows()}>
              {(row, position) => (
                <Option
                  listId={id}
                  index={position()}
                  active={position() === active()}
                  onHover={() => session.index.set(position())}
                  onChoose={() => choose(row)}
                >
                  <span class="truncate" dir="auto">
                    {row.label}
                  </span>
                  <Detail>{row.detail ?? TYPE_NAMES()[row.type]}</Detail>
                </Option>
              )}
            </For>
          </CaretList>
        )}
      </Show>
    )
  }
  return { extension: session.extension, Menu }
}

const TAB_NAMES = (): Record<MentionTab, string> => ({
  all: t`All`,
  people: t`People`,
  teams: t`Teams`,
  tasks: t`Tasks`,
  docs: t`Docs`,
  threads: t`Threads`,
  events: t`Events`,
})

const TYPE_NAMES = (): Record<MentionType | WikilinkRowKind, string> => ({
  user: t`Person`,
  team: t`Team`,
  task: t`Task`,
  doc: t`Doc`,
  message: t`Thread`,
  channel: t`Channel`,
  event: t`Event`,
  file: t`File`,
  folder: t`Folder`,
  project: t`Project`,
  heading: t`Heading`,
  block: t`Block`,
})

// --- `[[` and `![[` ---------------------------------------------------------------------------

export interface WikilinkPickerOptions {
  /** `[[` links, `![[` embeds (files listed too). */
  readonly kind: "link" | "embed"
  readonly editor: () => Editor | undefined
  /** The doc being edited, whose own headings `[[#` lists live; `null` outside a doc. */
  readonly docId: Accessor<string | null>
  readonly docTitle: Accessor<string>
  readonly within: Accessor<string | null>
  /** Creates a doc for the "Create doc" row; without it the row is not offered. */
  readonly createDoc?: (title: string) => Promise<{ readonly id: string; readonly title: string }>
}

const NO_ANCHORS: ReadonlyArray<DocAnchor> = []
/** Items the `[[` menu lists for a text, as many as quick find answers. */
const LINK_ROWS = 20

/** The `[[` (or `![[`) picker of one editor. */
export const createWikilinkPicker = (options: WikilinkPickerOptions) => {
  const picker: PickerExtension<WikilinkItem> =
    options.kind === "embed" ? EmbedPicker : WikilinkPicker
  const session: PickerSession<WikilinkItem> = createPickerSession(picker, { resetOnTrigger: true })
  const trigger = fromStore(session.trigger)
  const index = fromStore(session.index)
  const open = () => trigger() !== null
  const query = () => trigger()?.query ?? ""
  const parsed = () => parseWikilinkQuery(query())
  const search = () => wikilinkSearch(parsed(), options.docTitle())
  const project = useScopedProject(open, () => query().split("|")[0] ?? "")
  // Every query here is `useTypedQuery`, which never suspends: a `useQuery` read while its first
  // answer was on its way suspended the `Suspense` around the editor, which took the editor off the
  // page as soon as `[[` was typed, and the rest of the typing with it.
  const projects = useTypedQuery(() => ({ ...projectsQuery, enabled: open() }))
  const scoped = () => parsed().kind === "project" && project.found() !== null
  const found = useTypedQuery(() => ({
    ...quickFindQuery(search().searchText),
    enabled: open() && parsed().kind === "search",
  }))
  const aliased = useTypedQuery(() => ({
    ...docSwitchQuery(search().searchText),
    enabled: open() && parsed().kind === "search" && search().searchText !== "",
  }))
  const typed = useTypedQuery(() => ({
    ...searchResultsQuery(search().typedFilter),
    enabled: open() && search().typed,
  }))
  const inProject = useTypedQuery(() => {
    const named = project.scope()
    const at = project.found()
    return {
      ...searchResultsQuery(
        named !== null && at !== null ? scopedFilter(named, at.projectId) : { q: "" },
      ),
      enabled: open() && scoped(),
    }
  })
  const anchorDocs = useTypedQuery(() => ({
    ...searchResultsQuery(search().anchorDocFilter),
    enabled: open() && parsed().kind === "anchor" && !search().inCurrentDoc,
  }))
  const anchorTarget = () => anchorTargetOf(anchorDocs.data?.hits, search().anchorDoc)
  const stored = useTypedQuery(() => ({
    ...anchorsQuery((anchorTarget()?.entityId ?? "") as DocId),
    enabled:
      open() &&
      parsed().kind === "anchor" &&
      !search().inCurrentDoc &&
      anchorTarget() !== undefined,
  }))
  const listed = createMemo((): ReadonlyArray<SearchHit> => {
    const current = parsed()
    if (current.kind === "project" && scoped()) return inProject.data?.hits ?? NO_HITS
    if (
      current.kind === "search" ||
      (current.kind === "project" && current.otherwise.kind === "search")
    ) {
      // Docs first, found as the quick switcher finds them: quick find ranks titles that start
      // with the text first, so tasks or events starting so filled its 20 places and the doc
      // wanted ("Spec: the onboarding flow" for "onboarding") was never listed.
      const hits = found.data ?? NO_HITS
      const text = search().searchText.toLocaleLowerCase()
      const docs = new Map<string, SearchHit>()
      for (const hit of aliased.data ?? []) {
        // The switcher's looser matches (its letters in order) would crowd out exact tasks.
        const named = hit.match === "title" && hit.title.toLocaleLowerCase().includes(text)
        if (!named || docs.has(hit.docId)) continue
        docs.set(hit.docId, {
          entityId: hit.docId,
          type: "doc",
          title: hit.title,
          snippet: "",
          url:
            hit.projectSlug === null
              ? `/docs/${hit.docId}`
              : `/p/${hit.projectSlug}/docs/${hit.docId}`,
          projectId: hit.projectId,
          updatedAt: hit.updatedAt,
        })
      }
      for (const hit of hits)
        if (hit.type === "doc" && !docs.has(hit.entityId)) docs.set(hit.entityId, hit)
      return [...docs.values(), ...hits.filter((hit) => hit.type !== "doc")].slice(0, LINK_ROWS)
    }
    return search().typed ? (typed.data?.hits ?? NO_HITS) : NO_HITS
  })
  /** The project of a listed item, to tell same-named tasks and events apart. */
  const placeOf = (id: string): string | null => {
    const projectId = listed().find((hit) => hit.entityId === id)?.projectId ?? null
    return projectId === null
      ? null
      : (projects.data?.find((candidate) => candidate.id === projectId)?.name ?? null)
  }
  const rows = (): ReadonlyArray<WikilinkRow> => {
    if (!open()) return []
    const current = parsed()
    const live = options.editor()
    const all = wikilinkRows({
      parsed: current,
      docId: options.docId() ?? "",
      docTitle: options.docTitle(),
      files: options.kind === "embed",
      hits: listed(),
      aliased: aliased.data ?? [],
      anchorTarget: anchorTarget(),
      anchors: search().inCurrentDoc
        ? live === undefined || options.docId() === null
          ? NO_ANCHORS
          : extractAnchors(live.getJSON())
        : (stored.data ?? NO_ANCHORS),
      scope: scopeRow(project.found(), projects.data ?? []),
      projects: projectRows(query(), projects.data ?? []),
    })
    return options.createDoc === undefined ? all.filter((row) => row.kind !== "create") : all
  }
  const active = () => activeRow(index(), rows().length)
  const choose = (row: WikilinkRow) =>
    chooseWikilinkRow(session, row, parsed().alias, options.createDoc ?? (() => Promise.reject()))
  session.setKeyHandler((event) =>
    wikilinkKey(
      event,
      session,
      { parsed: parsed(), view: options.editor()?.view, active: active(), rows: rows() },
      choose,
    ),
  )
  const busy = () =>
    found.isFetching || typed.isFetching || inProject.isFetching || anchorDocs.isFetching
  const Menu = () => {
    const id = createUniqueId()
    return (
      <Show when={trigger()}>
        {(current) => (
          <CaretList
            id={id}
            rect={current().rect}
            label={options.kind === "embed" ? t`Embed` : t`Link`}
            count={rows().length}
            active={active()}
            busy={busy()}
            empty={t`No matches`}
          >
            <For each={rows()}>
              {(row, position) => (
                <Option
                  listId={id}
                  index={position()}
                  active={position() === active()}
                  onHover={() => session.index.set(position())}
                  onChoose={() => choose(row)}
                >
                  <Show
                    when={row.kind === "target" && row}
                    fallback={
                      <Show
                        when={row.kind === "project" && row}
                        fallback={
                          <span class="truncate" dir="auto">
                            {row.kind === "create" ? t`Create doc “${row.title}”` : ""}
                          </span>
                        }
                      >
                        {(projectRow) => (
                          <>
                            <span class="truncate" dir="auto">
                              {projectRow().project.name}
                            </span>
                            <Detail>{TYPE_NAMES().project}</Detail>
                          </>
                        )}
                      </Show>
                    }
                  >
                    {(target) => (
                      <>
                        <span class="truncate" dir="auto">
                          {target().label}
                        </span>
                        <Detail>
                          {[TYPE_NAMES()[target().type], placeOf(target().item.targetId)]
                            .filter((part) => part !== null)
                            .join(" · ")}
                        </Detail>
                      </>
                    )}
                  </Show>
                </Option>
              )}
            </For>
          </CaretList>
        )}
      </Show>
    )
  }
  return { extension: session.extension, Menu }
}

// --- `#` --------------------------------------------------------------------------------------

/** A row of the `#` menu: a tag (existing or new), or a task of the project by its number. */
type HashRow =
  | { readonly kind: "tag"; readonly path: string; readonly isNew: boolean }
  | { readonly kind: "task"; readonly hit: SearchHit }

/**
 * The `#` picker of one editor: the workspace's tags as typed (with `tags`), and inside a project
 * its tasks by number (`#34`), which become links to them.
 */
export const createHashPicker = (options: {
  readonly tags: boolean
  readonly projectId: Accessor<string | null>
}) => {
  const session = createPickerSession(TagPicker, { resetOnTrigger: true })
  const trigger = fromStore(session.trigger)
  const index = fromStore(session.index)
  const open = () => trigger() !== null
  const typed = () => (trigger()?.query ?? "").toLowerCase()
  const suggestions = useTypedQuery(() => ({
    ...tagSuggestQuery(typed()),
    enabled: options.tags && open() && typed() !== "",
  }))
  const taskFilter = () => hashTaskFilter(`#${typed()}`, options.projectId() as ProjectId | null)
  const tasks = useTypedQuery(() => ({
    ...searchResultsQuery(taskFilter() ?? { q: "" }),
    enabled: open() && taskFilter() !== null,
  }))
  const rows = (): ReadonlyArray<HashRow> => [
    ...(taskFilter() === null
      ? []
      : (tasks.data?.hits ?? NO_HITS)
          .filter((hit) => hit.type === "task")
          .map((hit) => ({ kind: "task" as const, hit }))),
    ...(options.tags
      ? tagRows(typed(), suggestions.data ?? []).map((row) => ({ kind: "tag" as const, ...row }))
      : []),
  ]
  const active = () => activeRow(index(), rows().length)
  const choose = (row: HashRow) =>
    session.trigger.get()?.insert(
      row.kind === "tag"
        ? row.path
        : {
            targetType: "task",
            targetId: row.hit.entityId,
            title: row.hit.title,
            anchor: null,
            alias: null,
          },
    )
  session.setKeyHandler((event) =>
    session.trigger.get() === null ? false : rowKey(event, session.index, active(), rows(), choose),
  )
  const Menu = () => {
    const id = createUniqueId()
    return (
      <Show when={trigger() !== null && rows().length > 0 && trigger()}>
        {(current) => (
          <CaretList
            id={id}
            rect={current().rect}
            label={options.tags ? t`Tags` : t`Tasks`}
            count={rows().length}
            active={active()}
            busy={suggestions.isFetching || tasks.isFetching}
            empty={null}
            class="w-72"
          >
            <For each={rows()}>
              {(row, position) => (
                <Option
                  listId={id}
                  index={position()}
                  active={position() === active()}
                  onHover={() => session.index.set(position())}
                  onChoose={() => choose(row)}
                >
                  <Show
                    when={row.kind === "task" && row}
                    fallback={
                      <>
                        <span class="truncate">#{row.kind === "tag" ? row.path : ""}</span>
                        <Show when={row.kind === "tag" && row.isNew}>
                          <Detail>{t`New tag`}</Detail>
                        </Show>
                      </>
                    }
                  >
                    {(task) => (
                      <>
                        <span class="truncate" dir="auto">
                          {task().hit.title}
                        </span>
                        <Detail>{TYPE_NAMES().task}</Detail>
                      </>
                    )}
                  </Show>
                </Option>
              )}
            </For>
          </CaretList>
        )}
      </Show>
    )
  }
  return { extension: session.extension, Menu }
}
