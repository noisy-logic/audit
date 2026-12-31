/**
 * The docs workspace, as Obsidian's: the explorer on the left, the open doc in the middle (two
 * panes when split, right or down), and its outline, links and comments on the right. The address
 * and the tabs are kept in step by `workspace-navigation`, new notes come from `workspace-create`;
 * this lays the panes out, on phones one at a time.
 */
import type { DocSwitchHit } from "@audit/domain/docs/schema"
import type { DocId } from "@audit/domain/ids"
import type { Me } from "@audit/domain/identity/schema"
import { IconButton } from "@audit/kit/button"
import { cx } from "@audit/kit/recipes.ts"
import { ResizeHandle } from "@audit/kit/resizable"
import { docFocus, setDocFocus } from "@audit/web-core/docs/focus"
import { docQuery, docTreeQuery } from "@audit/web-core/docs/queries"
import { docTabs, groupTabs, setTabPinned } from "@audit/web-core/docs/tabs"
import type { MovePlan } from "@audit/web-core/docs/tree-edits"
import {
  childrenOf,
  explorerTree,
  newItemParent,
  parentKey,
  type ExplorerItem,
} from "@audit/web-core/docs/tree"
import { updateLayout, workspaceLayoutOf } from "@audit/web-core/docs/workspace-layout"
import { callApi } from "@audit/web-core/api"
import { docHref } from "@audit/web-core/entity-links"
import { toast } from "@audit/web-core/toast"
import { sessionQuery } from "@audit/web-core/queries"
import { t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import { useNavigate, useParams, useSearch } from "@tanstack/solid-router"
import type { Editor } from "@tiptap/core"
import PanelLeft from "lucide-solid/icons/panel-left"
import PanelRight from "lucide-solid/icons/panel-right"
import {
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  onMount,
  Show,
  untrack,
} from "solid-js"
import { fromStore } from "../lib/reactive.ts"
import { usePageTitle } from "../shell/page-title.ts"
import { DocPane } from "./doc-pane.tsx"
import { useDocsTopBar } from "./docs-breadcrumb.tsx"
import { EmptyPane } from "./empty-pane.tsx"
import { ProjectDocs, useDocProjects } from "./project-docs.tsx"
import { Explorer } from "./explorer.tsx"
import { QuickSwitcher } from "./quick-switcher.tsx"
import type { DocsScope, DocsSearch } from "./scope.ts"
import { SidePane } from "./side-pane.tsx"
import { TabBar } from "./tab-bar.tsx"
import { exportEntries, useVaultTools } from "./vault/vault-menu.tsx"
import { useWorkspaceCommands } from "./workspace-commands.ts"
import { useDocCreation } from "./workspace-create.ts"
import { useDocsNavigation } from "./workspace-navigation.ts"
import { useDocWrites } from "./workspace-writes.tsx"

export interface DocsWorkspaceProps {
  readonly scope: DocsScope
  /** The top level's name: the project's, or "Workspace". */
  readonly scopeTitle: string
  /** The person may add docs here. */
  readonly writable: boolean
}

/** The least width a doc is read in; a split needs it for each of its two panes. */
const PANE_MIN = 360
/** The panes' widths, as their styles set them: a share of the workspace, within these bounds. */
const FILES = { min: 208, max: 480 }
const SIDE = { min: 224, max: 512 }
const paneWidth = (width: number, percent: number, bounds: { min: number; max: number }) =>
  Math.min(bounds.max, Math.max(bounds.min, (width * percent) / 100))

export const DocsWorkspace = (props: DocsWorkspaceProps) => {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const params = useParams({ strict: false })
  const rawSearch = useSearch({ strict: false })
  const search = () => rawSearch() as DocsSearch
  const session = useQuery(() => ({ ...sessionQuery, enabled: false }))
  const me = (): Me => session.data!
  const person = untrack(() => me().userId)
  const layout = fromStore(workspaceLayoutOf(person))
  const setLayout = (change: Parameters<typeof updateLayout>[1]) => updateLayout(person, change)
  const tabs = fromStore(docTabs)
  const focus = fromStore(docFocus)
  onCleanup(() => setDocFocus(false))

  const slug = props.scope.projectSlug
  const docId = (): DocId | undefined => {
    const current: object = params()
    return "docId" in current && typeof current.docId === "string"
      ? (current.docId as DocId)
      : undefined
  }
  const split = () => search().split as DocId | undefined
  const go = (href: string, replace = false) => void navigate({ href, replace })

  const treeQuery = useQuery(() => docTreeQuery(props.scope.projectId))
  const docProjects = useDocProjects()
  const tree = createMemo(() => (treeQuery.isSuccess ? explorerTree(treeQuery.data) : undefined))

  const nav = useDocsNavigation({ scope: props.scope, tabs, docId, split, go, queryClient })
  const vault = useVaultTools({
    scopeId: props.scope.scopeId,
    projectId: props.scope.projectId,
    projectSlug: props.scope.projectSlug,
    get writable() {
      return props.writable
    },
    newParent: () => {
      const current = tree()
      return current === undefined
        ? props.scope.scopeId
        : newItemParent(current, nav.activeDocId() ?? null, props.scope.scopeId)
    },
    openImported: (id) => nav.openDoc(id, "new-tab"),
  })
  const creation = useDocCreation({
    scope: props.scope,
    writable: () => props.writable,
    tree,
    activeDocId: nav.activeDocId,
    person,
    split,
    go,
  })

  const [mainEditor, setMainEditor] = createSignal<Editor>()
  const [sideEditor, setSideEditor] = createSignal<Editor>()
  const [mainSurface, setMainSurface] = createSignal<HTMLElement>()
  const [sideSurface, setSideSurface] = createSignal<HTMLElement>()
  const [revision, setRevision] = createSignal(0)
  const bump = () => setRevision((value) => value + 1)

  const writes = useDocWrites({ scope: props.scope, docId, split, go })

  useWorkspaceCommands({
    writable: () => props.writable,
    toggleReading: () => nav.toggleReading(nav.activeDocId()),
    newNote: () => void creation.newNote(),
    toggleSplit: nav.toggleSplit,
    openDaily: creation.openDaily,
    step: nav.step,
  })

  // `?comment=` opens the comments on that comment.
  createEffect(() => {
    if (search().comment === undefined) return
    setLayout((current) => ({ ...current, rightOpen: true, rightView: "comments" }))
  })
  const dropSearch = (...keys: ReadonlyArray<keyof DocsSearch>) => {
    const id = docId()
    if (id === undefined) return
    const kept = new URLSearchParams(location.search)
    for (const key of keys) kept.delete(key)
    const tail = kept.toString()
    go(`${docHref(id, slug)}${tail === "" ? "" : `?${tail}`}`, true)
  }

  const activeDoc = useQuery(() => ({
    ...docQuery((nav.activeDocId() ?? "") as DocId),
    enabled: nav.activeDocId() !== undefined,
  }))
  const activeDetail = () =>
    activeDoc.isSuccess && nav.activeDocId() !== undefined ? activeDoc.data : undefined
  usePageTitle(
    () => activeDetail()?.title ?? (slug === null ? t`Docs` : t`${props.scopeTitle} docs`),
  )
  useDocsTopBar({
    home: props.scope.home,
    projectSlug: slug,
    detail: activeDetail,
    siblings: () => {
      const current = tree()
      const id = nav.activeDocId()
      const item = id === undefined ? undefined : current?.items.get(id)
      if (current === undefined || item === undefined) return []
      return childrenOf(current, parentKey(current, item)).filter(
        (candidate) => candidate.kind === "doc" && candidate.id !== id,
      )
    },
    open: (id) => nav.openDoc(id, "same"),
  })

  // Phones show one column; the explorer and side pane slide over it on demand.
  const [phonePanel, setPhonePanel] = createSignal<"files" | "side">()
  createEffect(on(docId, () => setPhonePanel(undefined), { defer: true }))
  const leftShown = () => !focus() && layout().leftOpen
  // With no doc open there is nothing to outline: the middle's empty state is the screen's only.
  const rightShown = () => !focus() && layout().rightOpen && docId() !== undefined
  let workspace: HTMLDivElement | undefined
  let left: HTMLElement | undefined
  let right: HTMLElement | undefined
  const percentOf = (px: number) =>
    Math.min(50, Math.max(10, (px / (workspace?.clientWidth ?? 1200)) * 100))
  const [draggingTab, setDraggingTab] = createSignal(false)

  let tabStrip: HTMLDivElement | undefined
  let panes: HTMLDivElement | undefined
  /**
   * Its button goes with the pane: focus moves to the doc left, its tab (with no tabs shown, focus
   * mode, the first control of its pane).
   */
  const closeSplit = () => {
    nav.closeSplit()
    requestAnimationFrame(() => {
      const target =
        (tabStrip?.isConnected === true
          ? tabStrip.querySelector<HTMLElement>('a[aria-current="page"]')
          : null) ??
        panes?.querySelector<HTMLElement>("button, a[href], textarea, [contenteditable='true']")
      target?.focus()
    })
  }
  const paneActions = (pane: "main" | "side", id: () => DocId) => ({
    back: () => (pane === "main" ? nav.step(-1) : undefined),
    forward: () => (pane === "main" ? nav.step(1) : undefined),
    toggleReading: () => nav.toggleReading(id()),
    ...(pane === "main"
      ? { openToSide: () => nav.openSplit(id(), "right") }
      : { closeSplit, swap: nav.swap }),
    rename: (title: string) => writes.rename({ kind: "doc", id: id(), title }),
    remove: (doc: { readonly id: DocId; readonly title: string }) =>
      writes.askDelete({ targets: [{ kind: "doc", id: doc.id, title: doc.title }] }),
    createDoc: async (title: string) => {
      const created = await creation.createItem("doc", undefined, title)
      if (created === undefined) throw new Error("not created")
      return created
    },
    showSideView: (view: string) => {
      setLayout((current) => ({ ...current, rightOpen: true, rightView: view }))
      if (narrowRight()) setPhonePanel("side")
    },
  })

  // The workspace's own width decides, not the window's: the files and the side pane stand
  // beside the doc only while the doc (both docs, split) keeps room to be read, the side pane
  // giving way first. Otherwise they slide over it, as on phones.
  const [width, setWidth] = createSignal(window.innerWidth)
  onMount(() => {
    if (workspace === undefined) return
    if (workspace.clientWidth > 0) setWidth(workspace.clientWidth)
    // Zero is no width to decide by: the workspace leaves the page for a moment while the doc
    // loads, and the panes it would take away hid what they were showing at that moment (the
    // comment `?comment=` focuses).
    const resized = new ResizeObserver(([entry]) => {
      const next = entry?.contentBoxSize[0]?.inlineSize
      if (next !== undefined && next > 0) setWidth(next)
    })
    resized.observe(workspace)
    onCleanup(() => resized.disconnect())
  })
  // Two docs side by side need their room even with both panes over them; with less, the split
  // stacks them, each at the full width.
  const stacked = () => tabs().direction === "down" || width() < 2 * PANE_MIN
  const needed = () =>
    (docId() !== undefined && split() !== undefined && !stacked() ? 2 : 1) * PANE_MIN
  const filesWidth = () => paneWidth(width(), layout().leftSize, FILES)
  const narrowLeft = () => width() - filesWidth() < needed()
  const narrowRight = () =>
    width() -
      (leftShown() && !narrowLeft() ? filesWidth() : 0) -
      paneWidth(width(), layout().rightSize, SIDE) <
    needed()
  const filesInline = () => leftShown() && !narrowLeft()
  // On a phone with no doc open, the files are the page: an empty middle pointed at a hidden list.
  const filesAsPage = () => narrowLeft() && docId() === undefined && !focus()
  const sideInline = () => rightShown() && !narrowRight()
  const filesOpen = () => (narrowLeft() ? phonePanel() === "files" : leftShown())
  const sideOpen = () => (narrowRight() ? phonePanel() === "side" : rightShown())
  // A pane that now has room beside the doc stops sliding over it.
  createEffect(() => {
    const open = phonePanel()
    if ((open === "files" && !narrowLeft()) || (open === "side" && !narrowRight()))
      setPhonePanel(undefined)
  })
  let filesButton: HTMLButtonElement | undefined
  let sideButton: HTMLButtonElement | undefined
  // An open overlay takes focus, as a dialog would; closing it gives focus back to its button.
  const closePanel = () => {
    const open = phonePanel()
    setPhonePanel(undefined)
    ;(open === "files" ? filesButton : sideButton)?.focus()
  }
  // Escape from inside the open overlay closes it, unless something in it took the key first; a
  // menu it opened lies outside it and closes alone. Before the page's own Escape handlers, which
  // would close a tooltip and keep the key.
  createEffect(() => {
    const open = phonePanel()
    const panel = open === "files" ? left : open === "side" ? right : undefined
    if (panel === undefined) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return
      event.preventDefault()
      closePanel()
    }
    panel.addEventListener("keydown", onKey)
    onCleanup(() => panel.removeEventListener("keydown", onKey))
  })
  const sideToggle = (side: "files" | "side") => {
    if (side === "files" ? narrowLeft() : narrowRight()) {
      if (phonePanel() === side) return closePanel()
      setPhonePanel(side)
      ;(side === "files" ? left : right)?.focus()
      return
    }
    setLayout((current) =>
      side === "files"
        ? { ...current, leftOpen: !current.leftOpen }
        : { ...current, rightOpen: !current.rightOpen },
    )
  }

  return (
    <div
      ref={(element) => (workspace = element)}
      class="relative flex min-h-0 flex-1 overflow-hidden short:flex-none short:overflow-visible"
    >
      {/* Above the app's sidebar too, which stacks at z-40; the panels come after it, so on top. */}
      <Show when={phonePanel() !== undefined}>
        <div class="fixed inset-0 z-50 bg-backdrop" aria-hidden="true" onClick={closePanel} />
      </Show>
      <aside
        ref={(element) => (left = element)}
        aria-label={t`Docs`}
        tabIndex={-1}
        class={cx(
          "min-h-0 shrink-0 flex-col border-e border-hairline bg-surface outline-none",
          filesInline()
            ? "flex"
            : phonePanel() === "files" && !focus()
              ? "fixed inset-y-0 start-0 z-50 flex w-80"
              : filesAsPage()
                ? "flex min-w-0 flex-1 border-e-0"
                : "hidden",
        )}
        style={filesInline() ? { width: `${filesWidth()}px` } : undefined}
      >
        <Show when={filesAsPage()}>
          <h1 class="sr-only" tabIndex={-1} data-route-focus>
            {t`Docs`}
          </h1>
        </Show>
        <Explorer
          scope={props.scope}
          scopeTitle={props.scopeTitle}
          newEntries={creation.newEntries}
          onMoreOpen={creation.menuOpened}
          tree={tree}
          failed={() => treeQuery.isError}
          onRetry={() => void treeQuery.refetch()}
          activeDocId={nav.activeDocId}
          folder={() => search().folder}
          order={() => layout().treeSort}
          onOrder={(order) => setLayout((current) => ({ ...current, treeSort: order }))}
          autoReveal={() => layout().autoReveal}
          writable={() => props.writable}
          toolEntries={vault.entries}
          itemEntries={(item) => [
            ...(item.kind === "folder" && props.writable
              ? [{ label: t`Import vault here…`, onSelect: () => vault.importInto(item.id) }]
              : []),
            // As the open doc's own menu has them.
            ...(item.kind === "doc"
              ? [
                  {
                    label: t`Copy link`,
                    onSelect: () =>
                      void navigator.clipboard?.writeText(
                        new URL(docHref(item.id, slug), location.origin).href,
                      ),
                  },
                  {
                    label: t`Copy as Markdown`,
                    onSelect: () =>
                      void callApi((api) =>
                        api.docs.exportMarkdown({ params: { docId: item.id }, query: {} }),
                      )
                        .then((markdown) => navigator.clipboard.writeText(markdown))
                        .then(
                          () => toast({ tone: "success", title: t`Copied as Markdown` }),
                          () => toast({ tone: "error", title: t`Could not copy` }),
                        ),
                  },
                ]
              : []),
            ...exportEntries({ kind: item.kind, id: item.id, title: item.node.title }),
          ]}
          footer={slug === null ? <ProjectDocs /> : undefined}
          open={(id, mode) => nav.openDoc(id, mode)}
          create={async (kind, parentId) => {
            if (kind === "doc") {
              await creation.newNote(parentId === undefined ? {} : { parentId })
              return undefined
            }
            return (await creation.createItem("folder", parentId))?.id
          }}
          rename={(item: ExplorerItem, title) =>
            writes.rename({ kind: item.kind, id: item.id, title })
          }
          move={(plan: MovePlan) => writes.move(plan)}
          remove={(items, done) =>
            writes.askDelete({
              targets: items.map((item) => ({
                kind: item.kind,
                id: item.id,
                title: item.node.title,
              })),
              done,
            })
          }
        />
      </aside>
      <Show when={filesInline()}>
        <ResizeHandle
          size={filesWidth()}
          min={208}
          max={480}
          edge="end"
          label={t`Docs`}
          onResize={(px) => setLayout((current) => ({ ...current, leftSize: percentOf(px) }))}
        />
      </Show>
      <div class={cx("min-w-0 flex-1 flex-col bg-surface", filesAsPage() ? "hidden" : "flex")}>
        <Show when={!focus()}>
          <div class="flex shrink-0 items-end border-b border-hairline bg-elevated/60">
            <IconButton
              ref={(element: HTMLButtonElement) => (filesButton = element)}
              class="mb-1 ms-1 shrink-0"
              size="sm"
              icon={PanelLeft}
              label={filesOpen() ? t`Hide the Docs pane` : t`Show the Docs pane`}
              aria-expanded={filesOpen()}
              onClick={() => sideToggle("files")}
            />
            <div ref={(element) => (tabStrip = element)} class="min-w-0 flex-1">
              <TabBar
                tabs={() => groupTabs(tabs(), "main")}
                active={docId}
                pinned={() => tabs().pinned ?? []}
                onOpen={nav.openTabFrom}
                onClose={nav.closeTab}
                onCloseOthers={nav.closeOthers}
                onPin={setTabPinned}
                onSplit={(id, direction) => nav.openSplit(id, direction)}
                onReopen={nav.reopen}
                onNewTab={() => go(props.scope.home)}
                onReorder={nav.reorder}
                onDragging={setDraggingTab}
              />
            </div>
            <Show when={docId() !== undefined}>
              <IconButton
                ref={(element: HTMLButtonElement) => (sideButton = element)}
                class="mb-1 me-1 shrink-0"
                size="sm"
                icon={PanelRight}
                label={sideOpen() ? t`Hide side pane` : t`Show side pane`}
                aria-expanded={sideOpen()}
                onClick={() => sideToggle("side")}
              />
            </Show>
          </div>
        </Show>
        <div
          ref={(element) => (panes = element)}
          class={cx("relative flex min-h-0 flex-1", stacked() ? "flex-col" : "flex-row")}
        >
          <Show
            when={docId()}
            keyed
            fallback={
              <EmptyPane
                writable={props.writable}
                // On `/docs`, project folders listed beside an empty tree hold docs: none is open.
                none={
                  treeQuery.isSuccess &&
                  treeQuery.data.docs.length === 0 &&
                  treeQuery.data.folders.length === 0 &&
                  (slug !== null || docProjects().length === 0)
                }
                onCreate={() => void creation.newNote({ sameTab: true })}
              />
            }
          >
            {(id) => (
              <DocPane
                docId={id}
                projectSlug={slug}
                me={me()}
                reading={() => nav.readingOf(id)}
                actions={paneActions("main", () => id)}
                template={() => search().template}
                onTemplateApplied={() => dropSearch("template")}
                heading={() => search().heading ?? search().anchor}
                onHeadingShown={() => dropSearch("heading", "anchor")}
                onEditor={setMainEditor}
                onSurface={setMainSurface}
                onChange={bump}
                onDetail={nav.onMainDetail}
                onActivate={() => nav.setActivePane("main")}
              />
            )}
          </Show>
          <Show when={docId() !== undefined && split()} keyed>
            {(side) => (
              <>
                <div
                  class={cx("shrink-0 bg-hairline", stacked() ? "h-px w-full" : "h-full w-px")}
                  aria-hidden="true"
                />
                <DocPane
                  docId={side}
                  projectSlug={slug}
                  me={me()}
                  reading={() => nav.readingOf(side)}
                  actions={paneActions("side", () => side)}
                  onEditor={setSideEditor}
                  onSurface={setSideSurface}
                  onChange={bump}
                  onActivate={() => nav.setActivePane("side")}
                />
              </>
            )}
          </Show>
          <Show when={draggingTab()}>
            <div
              data-split-zone=""
              class="absolute inset-y-2 end-2 z-20 flex w-1/3 items-center justify-center rounded-xl border-2 border-dashed border-focus bg-focus/10 text-sm font-medium text-fg"
            >
              {t`Drop to open to the side`}
            </div>
          </Show>
        </div>
      </div>
      <Show when={sideInline()}>
        <ResizeHandle
          size={paneWidth(width(), layout().rightSize, SIDE)}
          min={224}
          max={520}
          edge="start"
          label={t`Side pane`}
          onResize={(px) => setLayout((current) => ({ ...current, rightSize: percentOf(px) }))}
        />
      </Show>
      <aside
        ref={(element) => (right = element)}
        aria-label={t`Side pane`}
        tabIndex={-1}
        class={cx(
          "min-h-0 shrink-0 flex-col border-s border-hairline bg-surface pt-1 outline-none",
          sideInline()
            ? "flex"
            : phonePanel() === "side" && !focus()
              ? "fixed inset-y-0 end-0 z-50 flex w-80"
              : "hidden",
        )}
        style={
          sideInline() ? { width: `${paneWidth(width(), layout().rightSize, SIDE)}px` } : undefined
        }
      >
        <SidePane
          docId={nav.activeDocId}
          projectSlug={slug}
          editor={() => (nav.sideActive() ? sideEditor() : mainEditor())}
          surface={() => (nav.sideActive() ? sideSurface() : mainSurface())}
          revision={revision}
          view={() => layout().rightView}
          onView={(view) => setLayout((current) => ({ ...current, rightView: view }))}
          comment={() => search().comment}
          onCommentShown={() => dropSearch("comment")}
        />
      </aside>
      {vault.dialog}
      <QuickSwitcher
        open={(hit: DocSwitchHit, newTab) =>
          nav.openDoc(hit.docId, newTab ? "new-tab" : "same", {
            projectSlug: hit.projectSlug,
            ...(hit.match === "heading" ? { heading: hit.text } : {}),
          })
        }
        projects={creation.otherProjects}
        {...(props.writable || creation.otherProjects().length > 0
          ? {
              create: (request) =>
                void creation.newNote({
                  title: request.title,
                  parentId: request.project === undefined ? props.scope.scopeId : undefined,
                  template: request.template,
                  project: request.project,
                  sameTab: !request.newTab && docId() !== undefined,
                }),
            }
          : {})}
        canCreateHere={props.writable}
      />
      {writes.dialogs}
    </div>
  )
}
