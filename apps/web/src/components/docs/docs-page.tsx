import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type TouchEvent as ReactTouchEvent,
} from "react"
import { Trans, useLingui } from "@lingui/react/macro"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { toast } from "sonner"
import { FilePlus, FileSearch, ListTree, PanelLeft, PanelRight, X } from "lucide-react"
import type { Editor } from "@tiptap/core"
import { WORKSPACE_SPACE_ID } from "@audit/domain/docs/schema"
import type { DocNode } from "@audit/domain/docs/schema"
import type { DocId, EntityId, ProjectId } from "@audit/domain/ids"
import { Button } from "@audit/ui/button.tsx"
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@audit/ui/resizable.tsx"
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@audit/ui/sheet.tsx"
import { Kbd } from "@audit/ui/kbd.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "@audit/ui/tooltip.tsx"
import { useSidebar } from "@audit/ui/sidebar.tsx"
import { EmptyState, ErrorMessage, LoadingRows } from "../feedback.tsx"
import { callApi } from "@audit/web-core/api"
import { docHref, docLocation } from "@audit/web-core/entity-links"
import { errorKind } from "@audit/web-core/errors"
import { modKey } from "@audit/web-core/platform"
import { sessionQuery } from "@audit/web-core/queries"
import { useRealtimeScopes } from "../../lib/realtime.ts"
import { sourceModeAvailable } from "@audit/web-core/source-mode"
import { DocEditorPane } from "./doc-editor-pane.tsx"
import { DocTree } from "./doc-tree.tsx"
import {
  closeTab,
  closeTabRemembered,
  docTabsNow,
  groupTabs,
  historyOf,
  moveTab,
  navigateInTab,
  neighbourAfterClose,
  openTab,
  reopenClosedTab,
  setSplitDirection,
  setSplitTab,
  setTabGroup,
  setTabPinned,
  setTabView,
  stepTab,
  viewOf,
  type DocTab,
} from "@audit/web-core/docs/tabs"
import { setDocFocus, toggleDocFocus } from "@audit/web-core/docs/focus"
import type { PendingAnchor } from "./comments-panel.tsx"
import { NewDocDialog } from "./new-doc-dialog.tsx"
import { VaultImportDialog } from "./vault-import-dialog.tsx"
import { VaultMenu } from "./vault-menu.tsx"
import { docQuery, docTreeQuery } from "@audit/web-core/docs/queries"
import { headingsFromDoc } from "./outline.ts"
import { scrollToAnchor } from "./anchor-scroll.ts"
import { DailyNoteButton, dailySettingQuery, todayIn } from "./daily-note.tsx"
import { LeftSidebar, RightSidebar } from "./side-panes.tsx"
import { StatusBar, type Collaborator, type DocView } from "./status-bar.tsx"
import type { SyncState } from "@audit/web-core/docs/sync-state"
import { TabBar, TAB_DRAG_TYPE } from "./tab-bar.tsx"
import { requestPaneCommand, sendPaneCommand } from "@audit/web-core/docs/pane-commands"
import { usePageTitle } from "../shell/page-title.ts"
import { setQuickSwitcherOpen } from "@audit/web-core/docs/quick-switcher"
import { openCommandPalette } from "@audit/web-core/palette/store"
import {
  toggleBookmarkIn,
  updateLayout,
  type RightView,
  type WorkspaceLayout,
} from "@audit/web-core/docs/workspace-layout"
import { buildTree, type TreeNode } from "@audit/web-core/docs/tree"
import { useDocFocus, useWorkspaceLayout } from "./workspace-hooks.ts"
import { useDocTabs } from "./doc-tabs.ts"

interface DocsWorkspaceProps {
  /** `null` for the workspace space, otherwise the project whose docs are shown. */
  readonly projectId: ProjectId | null
  readonly projectKey: string | null
  readonly docId: DocId | null
  /** Doc shown in the second tab group (route search `split`). Desktop only. */
  readonly split?: DocId | undefined
  readonly onSplitChange: (split: DocId | undefined) => void
  /** Template chosen when the doc was created; applied by the editor on first open. */
  readonly template?: string | undefined
  /** The template was applied, or the doc turned out not to need it: the route drops `template`. */
  readonly onTemplateDone?: (() => void) | undefined
  /** Heading to scroll the main doc to once it loads (route search `heading`). */
  readonly heading?: string | undefined
  readonly onHeadingDone?: (() => void) | undefined
  /** Heading or block id to scroll the main doc to once it loads (route search `anchor`). */
  readonly anchor?: string | undefined
  readonly onAnchorDone?: (() => void) | undefined
  /** A comment of the main doc to show in the Comments panel once it loads (route search `comment`). */
  readonly comment?: string | undefined
  readonly onCommentDone?: (() => void) | undefined
  /** Id of a new-doc request from elsewhere (for example the command palette). */
  readonly newRequest?: string | undefined
}

/** Subscribes to a media query; `false` on the server. */
const useMedia = (query: string) =>
  useSyncExternalStore(
    (notify) => {
      const list = window.matchMedia(query)
      list.addEventListener("change", notify)
      return () => list.removeEventListener("change", notify)
    },
    () => window.matchMedia(query).matches,
    () => false,
  )

const insideOverlay = (target: EventTarget | null) =>
  target instanceof Element &&
  target.closest("[role='dialog'],[role='menu'],[role='listbox']") !== null

type Group = "main" | "side"

/** Collaborators and connection of the doc a tab group shows, for the status bar. */
interface PaneStatus {
  readonly presence: ReadonlyArray<Collaborator>
  readonly sync: SyncState
}

const NO_STATUS: PaneStatus = { presence: [], sync: "connecting" }

/** Narrowest file tree, note and side panel, in pixels. */
const TREE_MIN = 200
const NOTE_MIN = 400
const PANEL_MIN = 240

/** How far a swipe from a screen edge must travel to open a side pane on a phone, in px. */
const SWIPE_DISTANCE = 60
const EDGE = 28

const allIds = (nodes: ReadonlyArray<TreeNode>): string[] =>
  nodes.flatMap((node) =>
    node.children.length === 0 ? [] : [node.doc.id as string, ...allIds(node.children)],
  )

/**
 * The docs workspace, laid out as Obsidian's: a left side pane (files, search, tags, bookmarks),
 * one or two tab groups of notes (split right or down), a right side pane (backlinks, outgoing
 * links, outline, tags, properties, local graph, comments, versions) and a status bar. Side panes
 * collapse and resize, remembered per person. On a phone one pane shows at a time; the side panes
 * slide in from the edges. The same workspace serves the space and each project.
 */
/** How long a linked comment may take to load before the page stops looking for it. */
const COMMENT_WAIT_MS = 10_000

export const DocsWorkspace = ({
  projectId,
  projectKey,
  docId,
  split,
  onSplitChange,
  template,
  onTemplateDone,
  heading,
  onHeadingDone,
  anchor,
  onAnchorDone,
  comment,
  onCommentDone,
  newRequest,
}: DocsWorkspaceProps) => {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const tree = useQuery(docTreeQuery(projectId))
  const session = useQuery(sessionQuery)
  const dailySetting = useQuery({
    ...dailySettingQuery(projectId ?? ("" as ProjectId)),
    enabled: projectId !== null,
  })
  const person = session.data?.userId ?? "anonymous"
  const layout = useWorkspaceLayout(person)
  const setLayout = useCallback(
    (change: (current: WorkspaceLayout) => WorkspaceLayout) => updateLayout(person, change),
    [person],
  )
  const hrefFor = useCallback((id: DocId) => docHref(id, projectKey), [projectKey])
  const parentId: EntityId = projectId ?? WORKSPACE_SPACE_ID
  const indexHref = projectKey === null ? "/docs" : `/p/${projectKey}/docs`
  const md = useMedia("(min-width: 768px)")
  const wide = useMedia("(min-width: 1024px)")
  const focused = useDocFocus()
  const tabs = useDocTabs()
  const navigate = useNavigate()
  const sidebar = useSidebar()
  const sidebarOpen = sidebar.open
  const setSidebarOpen = sidebar.setOpen
  const [mainEditor, setMainEditor] = useState<Editor | null>(null)
  const [sideEditor, setSideEditor] = useState<Editor | null>(null)
  const [status, setStatus] = useState<Readonly<Record<Group, PaneStatus>>>({
    main: NO_STATUS,
    side: NO_STATUS,
  })
  const [activeGroup, setActiveGroup] = useState<Group>("main")
  const [pending, setPending] = useState<PendingAnchor | null>(null)
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())
  const [revealRequest, setRevealRequest] = useState(0)
  const [search, setSearch] = useState("")
  const [phonePane, setPhonePane] = useState<"left" | "right" | null>(null)
  const touchStart = useRef<{ readonly x: number; readonly y: number } | null>(null)
  const [subNew, setSubNew] = useState<{
    readonly parent: EntityId
    readonly request: string
    readonly forNewRequest: string | undefined
  } | null>(null)
  // A sub-doc request only applies to the `new` request it was created for.
  const activeSubNew = subNew !== null && subNew.forNewRequest === newRequest ? subNew : null
  // The folder a vault import goes under while its dialog is open.
  const [vaultParent, setVaultParent] = useState<EntityId | null>(null)
  const sidebarBeforeFocus = useRef<boolean | null>(null)
  const splitPaneRef = useRef<HTMLDivElement>(null)
  const workspaceRef = useRef<HTMLDivElement>(null)
  const [workspaceWidth, setWorkspaceWidth] = useState(Number.POSITIVE_INFINITY)
  useEffect(() => {
    const element = workspaceRef.current
    if (element === null) return
    const observer = new ResizeObserver(([entry]) => {
      if (entry !== undefined) setWorkspaceWidth(entry.contentRect.width)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const [dragging, setDragging] = useState(false)
  // Content, version and comment changes of a doc reach only the clients that have it open.
  useRealtimeScopes([
    docId === null ? null : `entity:${docId}`,
    split === undefined ? null : `entity:${split}`,
  ])

  const docs: ReadonlyArray<DocNode> = tree.data ?? []
  // The tab reads "<note> · <workspace>": the breadcrumb leaves the note's name out.
  const openDoc = docId === null ? undefined : docs.find((doc) => doc.id === docId)
  usePageTitle(openDoc === undefined ? undefined : openDoc.title || t`Untitled`)
  const showSplit = split !== undefined && wide
  const mainTabs = groupTabs(tabs, "main")
  const sideTabs = groupTabs(tabs, "side")
  const pinned = useMemo(() => new Set<string>(tabs.pinned ?? []), [tabs.pinned])
  const bookmarked = useMemo(
    () => new Set<string>(layout.bookmarks.map((bookmark) => bookmark.id)),
    [layout.bookmarks],
  )

  // The route moved to a doc: as in Obsidian, the current tab follows it (keeping where it was
  // for Back), unless the doc is open in a tab already, the move asked for a new tab, or the
  // current tab is pinned. Opening the page fresh (a reload, a typed address) opens a tab.
  // A doc this person cannot open gets no tab (it would read "Untitled"); one already open for it
  // (it was deleted, or access was taken away) closes.
  const routeDoc = useQuery({ ...docQuery(docId ?? ("" as DocId)), enabled: docId !== null })
  const routeDocLoaded = routeDoc.isSuccess
  const routeDocKind = routeDoc.isError ? errorKind(routeDoc.error) : null
  const routeDocFailed = routeDocKind === "notFound" || routeDocKind === "forbidden"
  useEffect(() => {
    if (docId !== null && routeDocFailed) closeTab(docId)
  }, [docId, routeDocFailed])
  const shownDoc = useRef<DocId | null>(null)
  useEffect(() => {
    if (docId === null || !routeDocLoaded) return
    const before = shownDoc.current
    shownDoc.current = docId
    const now = docTabsNow()
    const isOpen = now.tabs.some((tab) => tab.id === docId)
    if (before === null || before === docId || isOpen || now.pendingReplace?.to === docId) {
      openTab({ id: docId, projectKey })
    } else {
      navigateInTab(before, { id: docId, projectKey })
    }
  }, [docId, projectKey, routeDocLoaded])

  // A new-doc request (the command palette, a sub-doc) opens its dialog from the file tree's
  // toolbar, so the files view must be on screen.
  useEffect(() => {
    if (newRequest === undefined && subNew === null) return
    setLayout((current) =>
      current.leftOpen && current.leftView === "files"
        ? current
        : { ...current, leftOpen: true, leftView: "files" },
    )
  }, [newRequest, subNew, setLayout])
  const [shownRequest, setShownRequest] = useState(newRequest)
  if (shownRequest !== newRequest) {
    setShownRequest(newRequest)
    if (newRequest !== undefined && !md) setPhonePane("left")
  }

  // The split shows one of the second group's tabs; it is remembered with the tabs, so browsing
  // in the main group, or coming back to the docs page later, keeps it.
  useEffect(() => {
    if (split === undefined) return
    if (!docTabsNow().tabs.some((tab) => tab.id === split)) openTab({ id: split, projectKey })
    setSplitTab(split)
  }, [split, projectKey])
  const storedSplit = tabs.split
  useEffect(() => {
    if (!wide || docId === null || split !== undefined || storedSplit === null) return
    // Opening the split's doc in the main group moves it back there.
    if (storedSplit === docId) onSplitChange(setTabGroup(docId, "main") ?? undefined)
    else onSplitChange(storedSplit)
  }, [wide, docId, split, storedSplit, onSplitChange])

  // Focus mode collapses the app sidebar and restores its previous state on exit.
  useEffect(() => {
    if (focused && sidebarBeforeFocus.current === null) {
      sidebarBeforeFocus.current = sidebarOpen
      setSidebarOpen(false)
    } else if (!focused && sidebarBeforeFocus.current !== null) {
      setSidebarOpen(sidebarBeforeFocus.current)
      sidebarBeforeFocus.current = null
    }
  }, [focused, sidebarOpen, setSidebarOpen])
  useEffect(
    () => () => {
      setDocFocus(false)
    },
    [],
  )

  const activeDoc = activeGroup === "side" && showSplit ? split : docId
  const activeDetail = useQuery({
    ...docQuery(activeDoc ?? ("" as DocId)),
    enabled: activeDoc !== null,
  })
  // A doc this person cannot open (hidden, deleted) shows only its pane's notice: no status, links or
  // outline for it.
  const openableDoc = activeDetail.isError ? null : (activeDoc ?? null)
  const activeRole = activeDetail.data?.myRole
  const activeCanWrite = activeRole === "manager" || activeRole === "editor"
  const sourceMode =
    session.data !== undefined && session.data !== null && sourceModeAvailable(session.data)
  const activeView: DocView = viewOf(
    tabs.tabs.find((tab) => tab.id === activeDoc),
    activeCanWrite,
    sourceMode,
  )
  const toggleReading = (id: DocId) => {
    const tab = docTabsNow().tabs.find((candidate) => candidate.id === id)
    setTabView(id, tab?.reading === true ? "edit" : "read")
  }

  // A heading picked in the quick switcher: jump to it once the doc's content has arrived.
  useEffect(() => {
    if (mainEditor === null || heading === undefined) return
    const jump = () => {
      const target = headingsFromDoc(mainEditor.getJSON()).find(
        (item) => item.text === heading.trim(),
      )
      if (target === undefined) return false
      mainEditor
        .chain()
        .focus()
        .setTextSelection(target.pos + 1)
        .scrollIntoView()
        .run()
      onHeadingDone?.()
      return true
    }
    if (jump()) return
    const onUpdate = () => {
      if (jump()) mainEditor.off("update", onUpdate)
    }
    mainEditor.on("update", onUpdate)
    return () => {
      mainEditor.off("update", onUpdate)
    }
  }, [mainEditor, heading, onHeadingDone])

  // A wikilink to a heading or block: scroll to it once the doc's content has arrived.
  useEffect(() => {
    if (mainEditor === null || anchor === undefined) return
    const jump = () => {
      if (!scrollToAnchor(mainEditor.view.dom, anchor)) return false
      onAnchorDone?.()
      return true
    }
    if (jump()) return
    const onUpdate = () => {
      if (jump()) mainEditor.off("update", onUpdate)
    }
    mainEditor.on("update", onUpdate)
    return () => {
      mainEditor.off("update", onUpdate)
    }
  }, [mainEditor, anchor, onAnchorDone])

  /** Navigates the main group to `id`, keeping the split. */
  const showInMain = (id: DocId, projectKeyOf: string | null = projectKey) => {
    const keep = split !== undefined && split !== id ? split : undefined
    void navigate({
      to: docHref(id, projectKeyOf),
      search: keep === undefined ? {} : { split: keep },
    })
  }

  const openSide = (id: DocId, direction: "right" | "down" = "right") => {
    if (id === docId) return
    if (!docTabsNow().tabs.some((tab) => tab.id === id)) openTab({ id, projectKey })
    setSplitDirection(direction)
    setSplitTab(id)
    onSplitChange(id)
  }

  const closeSplit = () => {
    setSplitTab(null)
    onSplitChange(undefined)
    setActiveGroup("main")
  }

  /** The doc a click lands on, when it is a doc link this workspace can show. */
  const docTarget = (event: ReactMouseEvent) =>
    event.button === 0 ? paneDocTarget(event.target, projectKey) : null

  /**
   * Links clicked in a tab group, as Obsidian opens them: a plain click on a doc link opens it in
   * the same group (the split's group keeps it there), Ctrl/⌘-click in a new tab of that group,
   * and Ctrl/⌘+Alt-click in the other group. Other links, and docs of another project, keep their
   * default. The mousedown of a modified click is swallowed, so the editor's own link handling
   * never sees it.
   */
  const paneLinks = (from: Group) => ({
    onMouseDownCapture: (event: ReactMouseEvent) => {
      if (!(event.ctrlKey || event.metaKey) || docTarget(event) === null) return
      event.preventDefault()
      event.stopPropagation()
    },
    onClickCapture: (event: ReactMouseEvent) => {
      const target = docTarget(event)
      if (target === null) return
      const modified = event.ctrlKey || event.metaKey
      if (!modified && (from === "main" || !followsOnPlainClick(event.target))) return
      event.preventDefault()
      event.stopPropagation()
      if (modified && event.altKey && wide) {
        if (from === "main") openSide(target)
        else if (target !== docId) showInMain(target)
        return
      }
      if (from === "side" && split !== undefined) {
        if (modified) openTab({ id: target, projectKey })
        else navigateInTab(split, { id: target, projectKey })
        openSide(target, tabs.direction ?? "right")
        return
      }
      openTab({ id: target, projectKey })
      showInMain(target)
    },
  })

  const swap = () => {
    if (docId === null || split === undefined) return
    setTabGroup(split, "main")
    setTabGroup(docId, "side")
    void navigate({ to: docHref(split, projectKey), search: { split: docId } })
  }

  const closeDocTab = (id: DocId) => {
    const inSide = (tabs.side ?? []).includes(id)
    if (inSide) {
      const next = setTabGroup(id, "main")
      closeTabRemembered(id)
      onSplitChange(next ?? undefined)
      return
    }
    const next = neighbourAfterClose(mainTabs, id)
    closeTabRemembered(id)
    if (id !== docId) return
    if (next === null) {
      void navigate({ to: indexHref, search: split === undefined ? {} : { split } })
      return
    }
    const nextTab = tabs.tabs.find((tab) => tab.id === next)
    showInMain(next, nextTab?.projectKey ?? null)
  }

  const closeOthers = (id: DocId) => {
    const inSide = (tabs.side ?? []).includes(id)
    for (const tab of inSide ? sideTabs : mainTabs) {
      if (tab.id !== id && !pinned.has(tab.id)) closeTab(tab.id)
    }
    if (inSide) onSplitChange(id)
    else if (id !== docId) showInMain(id)
  }

  const step = (group: Group, direction: -1 | 1) => {
    const from = group === "side" ? split : docId
    if (from === null || from === undefined) return
    const to = stepTab(from, direction)
    if (to === null) return
    if (group === "side") onSplitChange(to)
    else showInMain(to)
    requestPaneCommand(to, "focus")
  }

  const reopen = () => {
    const tab = reopenClosedTab()
    if (tab !== null) showInMain(tab.id, tab.projectKey)
  }

  const createNote = useMutation({
    mutationFn: () =>
      callApi((api) => api.docs.create({ payload: { parentId, title: t`Untitled` } })),
    onSuccess: (doc) => {
      void queryClient.invalidateQueries({ queryKey: ["docs"] })
      openTab({ id: doc.id, projectKey })
      showInMain(doc.id)
      // As in Obsidian, a new note starts with its title selected for typing.
      requestPaneCommand(doc.id, "title")
    },
    onError: () => toast.error(t`Could not create the doc`),
  })

  const toggleBookmarks = (items: ReadonlyArray<DocNode>) =>
    setLayout((current) =>
      items.reduce(
        (next, doc) =>
          toggleBookmarkIn(next, { id: doc.id, projectKey, title: doc.title || t`Untitled` }),
        current,
      ),
    )

  const reveal = (id: DocId | null = docId) => {
    if (id === null) return
    setLayout((current) => ({ ...current, leftOpen: true, leftView: "files" }))
    if (!md) setPhonePane("left")
    if (id !== docId) showInMain(id)
    setRevealRequest((count) => count + 1)
  }

  // Too narrow for the tree, a readable note and the side panel at once: the side panel goes first.
  const crowded = workspaceWidth < TREE_MIN + NOTE_MIN + PANEL_MIN
  const rightShown = layout.rightOpen && !(crowded && layout.leftOpen)

  const showRight = (view: RightView) => {
    setLayout((current) => ({
      ...current,
      rightOpen: true,
      rightView: view,
      leftOpen: crowded ? false : current.leftOpen,
    }))
    if (!md) setPhonePane("right")
  }

  // A link to a doc comment (a backlink, a notification): open the Comments panel, then scroll to
  // the comment and put focus on it once it has rendered.
  const openComments = useEffectEvent(() => showRight("comments"))
  const commentDone = useEffectEvent(() => onCommentDone?.())
  useEffect(() => {
    if (comment === undefined) return
    const started = Date.now()
    const find = () => {
      const element = document.querySelector<HTMLElement>(
        `[data-comment-id="${CSS.escape(comment)}"]`,
      )
      if (element === null) {
        // A deleted or hidden comment never renders: stop looking after a while.
        if (Date.now() - started < COMMENT_WAIT_MS) frame = requestAnimationFrame(find)
        else commentDone()
        return
      }
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches
      element.scrollIntoView({ block: "center", behavior: reduced ? "auto" : "smooth" })
      if (!element.hasAttribute("tabindex")) element.tabIndex = -1
      element.focus({ preventScroll: true })
      element.dataset.targeted = ""
      commentDone()
    }
    // On the next frame: the panel opens once the doc page itself is on screen.
    let frame = requestAnimationFrame(() => {
      openComments()
      find()
    })
    return () => cancelAnimationFrame(frame)
  }, [comment])

  const onKeyDown = (event: KeyboardEvent | ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" && focused && !insideOverlay(event.target)) {
      setDocFocus(false)
      return
    }
    if (!(event.ctrlKey || event.metaKey)) return
    // Keys pressed inside the split pane act on its doc.
    const inSplit =
      split !== undefined &&
      event.target instanceof Node &&
      splitPaneRef.current?.contains(event.target) === true
    const group: Group = inSplit ? "side" : "main"
    const here = inSplit ? split : docId
    const handled = () => {
      event.preventDefault()
      event.stopPropagation()
    }
    const { code, altKey, shiftKey } = event
    if (code === "KeyE" && !altKey && !shiftKey && here !== null) {
      handled()
      // The editor gives way to the reading view (or back); focus that was in the text follows it
      // there instead of falling to the page.
      const inText =
        event.target instanceof Element &&
        event.target.closest(".ProseMirror, textarea, .cm-content") !== null
      toggleReading(here)
      if (inText) requestPaneCommand(here, "focus")
    } else if (code === "Period" && !altKey) {
      handled()
      toggleDocFocus()
    } else if (code === "KeyW" && altKey && here !== null) {
      // Ctrl/⌘+W belongs to the browser.
      handled()
      if (!pinned.has(here)) closeDocTab(here)
    } else if (code === "KeyT" && altKey && shiftKey) {
      handled()
      reopen()
    } else if (code === "KeyT" && altKey) {
      handled()
      void navigate({ to: indexHref, search: split === undefined ? {} : { split } })
    } else if (code === "KeyN" && altKey && !shiftKey) {
      handled()
      if (!createNote.isPending) createNote.mutate()
    } else if ((code === "ArrowLeft" || code === "ArrowRight") && altKey && !shiftKey) {
      handled()
      step(group, code === "ArrowLeft" ? -1 : 1)
    } else if (code === "KeyF" && shiftKey && !altKey) {
      handled()
      const selected = window.getSelection()?.toString().trim() ?? ""
      if (selected !== "") setSearch(selected.slice(0, 200))
      setLayout((current) => ({ ...current, leftOpen: true, leftView: "search" }))
      if (!md) setPhonePane("left")
    } else if ((code === "KeyF" || code === "KeyH") && !shiftKey && !altKey && here !== null) {
      // Pressed outside the note's own text (the title, a side pane): find in the active note.
      handled()
      sendPaneCommand(here, code === "KeyF" ? "find" : "replace")
    } else if (code === "KeyP" && !altKey && !shiftKey) {
      // Ctrl/⌘+K inserts a link in a note, so the palette also answers to Ctrl/⌘+P here.
      handled()
      openCommandPalette()
    } else if (code === "KeyG" && !altKey && !shiftKey) {
      handled()
      void navigate({ to: projectKey === null ? "/graph" : `/p/${projectKey}/graph` })
    } else if (code === "Backslash" && altKey && wide && docId !== null) {
      handled()
      if (split !== undefined) {
        closeSplit()
        return
      }
      const other = mainTabs
        .filter((tab) => tab.id !== docId)
        .reduce<DocTab | undefined>(
          (best, tab) => (best === undefined || tab.lastActive > best.lastActive ? tab : best),
          undefined,
        )
      if (other !== undefined) openSide(other.id)
    } else if (
      (code === "Tab" || ((code === "PageDown" || code === "PageUp") && altKey)) &&
      docId !== null
    ) {
      // Ctrl+Tab reaches pages only in some browsers; Ctrl/⌘+Alt+PageUp/PageDown always does.
      const list = inSplit ? sideTabs : mainTabs
      if (list.length < 2) return
      handled()
      const count = list.length
      const index = list.findIndex((tab) => tab.id === here)
      const back = code === "PageUp" || (code === "Tab" && shiftKey)
      const next = list[(index + (back ? -1 : 1) + count) % count]
      if (next === undefined) return
      if (inSplit) onSplitChange(next.id)
      else showInMain(next.id, next.projectKey)
      requestPaneCommand(next.id, "focus")
    }
  }
  // Keys pressed outside the workspace (on the page itself once focus left a removed control, the
  // shell's sidebar) work too, except where they type text or belong to a dialog or menu.
  const onOutsideKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented) return
    const target = event.target
    if (target instanceof Node && workspaceRef.current?.contains(target) === true) return
    if (
      target instanceof Element &&
      target.closest(
        "input, textarea, select, [contenteditable='true'], [role='dialog'], [role='alertdialog'], [role='menu']",
      ) !== null
    ) {
      return
    }
    onKeyDown(event)
  })
  useEffect(() => {
    document.addEventListener("keydown", onOutsideKey)
    return () => document.removeEventListener("keydown", onOutsideKey)
  }, [])

  const treeBody = tree.isPending ? (
    <LoadingRows />
  ) : tree.isError ? (
    <ErrorMessage error={tree.error} onRetry={() => void tree.refetch()} size="sm" />
  ) : tree.data.length === 0 ? (
    <EmptyState
      size="sm"
      icon={FilePlus}
      title={t`No documents yet`}
      action={
        <Button
          size="sm"
          variant="outline"
          onClick={() => createNote.mutate()}
          disabled={createNote.isPending}
        >
          {t`New document`}
        </Button>
      }
    />
  ) : (
    <div className="space-y-3">
      {projectId !== null && dailySetting.data?.enabled === true && (
        <DailyNoteButton
          date={todayIn(session.data?.timezone ?? "UTC")}
          projectId={projectId}
          projectKey={projectKey ?? undefined}
          label={t`Today's project note`}
        />
      )}
      <DocTree
        docs={tree.data}
        activeDocId={docId}
        hrefFor={hrefFor}
        projectKey={projectKey ?? undefined}
        onOpenSide={wide ? (id) => openSide(id) : undefined}
        onOpenBelow={wide ? (id) => openSide(id, "down") : undefined}
        onImportVault={setVaultParent}
        onToggleBookmark={toggleBookmarks}
        bookmarked={bookmarked}
        order={layout.treeSort}
        autoReveal={layout.autoReveal}
        revealRequest={revealRequest}
        collapsed={collapsed}
        onCollapsedChange={setCollapsed}
        rootId={parentId}
      />
    </div>
  )

  const leftPane = (
    <LeftSidebar
      view={layout.leftView}
      onViewChange={(leftView) => setLayout((current) => ({ ...current, leftView }))}
      files={treeBody}
      fileActions={
        <>
          <NewDocDialog
            parentId={activeSubNew?.parent ?? parentId}
            hrefFor={hrefFor}
            requestId={activeSubNew?.request ?? newRequest}
          />
          <VaultMenu projectId={projectId} onImport={() => setVaultParent(parentId)} />
        </>
      }
      order={layout.treeSort}
      onOrderChange={(treeSort) => setLayout((current) => ({ ...current, treeSort }))}
      autoReveal={layout.autoReveal}
      onAutoRevealChange={(autoReveal) => setLayout((current) => ({ ...current, autoReveal }))}
      onCollapseAll={() => setCollapsed(new Set(allIds(buildTree(docs))))}
      onExpandAll={() => setCollapsed(new Set())}
      onReveal={() => reveal()}
      projectId={projectId}
      projectKey={projectKey}
      docs={docs}
      bookmarks={layout.bookmarks}
      onRemoveBookmark={(id) =>
        setLayout((current) => ({
          ...current,
          bookmarks: current.bookmarks.filter((bookmark) => bookmark.id !== id),
        }))
      }
      onClose={() => setLayout((current) => ({ ...current, leftOpen: false }))}
      search={search}
      onSearchChange={setSearch}
    />
  )

  const rightPane = (
    <RightSidebar
      docId={openableDoc}
      view={layout.rightView}
      onViewChange={(rightView) => setLayout((current) => ({ ...current, rightView }))}
      editor={activeGroup === "side" && showSplit ? sideEditor : mainEditor}
      pending={pending}
      onPendingDone={() => setPending(null)}
      currentUserId={session.data?.userId ?? null}
      projectKey={projectKey}
      timezone={session.data?.timezone ?? "UTC"}
      onClose={() => setLayout((current) => ({ ...current, rightOpen: false }))}
    />
  )

  const sidebarToggle = (side: "left" | "right") => {
    const open = side === "left" ? layout.leftOpen : rightShown
    const label =
      side === "left"
        ? open
          ? t`Collapse left sidebar`
          : t`Expand left sidebar`
        : open
          ? t`Collapse right sidebar`
          : t`Expand right sidebar`
    const Icon = side === "left" ? PanelLeft : PanelRight
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={label}
              aria-expanded={md ? open : phonePane === side}
              onClick={() => {
                if (!md) {
                  setPhonePane(side)
                  return
                }
                setLayout((current) =>
                  side === "left"
                    ? { ...current, leftOpen: !current.leftOpen }
                    : rightShown
                      ? { ...current, rightOpen: false }
                      : // Opened where the three panes do not fit: the tree makes room.
                        {
                          ...current,
                          rightOpen: true,
                          leftOpen: crowded ? false : current.leftOpen,
                        },
                )
              }}
              className="text-fg-muted"
            />
          }
        >
          <Icon aria-hidden="true" />
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
    )
  }

  // Awareness changes with every caret move; only a change in who is here re-renders.
  const reportStatus = (group: Group) => ({
    onPresence: (presence: ReadonlyArray<Collaborator>) =>
      setStatus((current) =>
        samePeople(current[group].presence, presence)
          ? current
          : { ...current, [group]: { ...current[group], presence } },
      ),
    onSync: (sync: SyncState) =>
      setStatus((current) =>
        current[group].sync === sync
          ? current
          : { ...current, [group]: { ...current[group], sync } },
      ),
  })

  const paneFor = (group: Group, id: DocId) => {
    const history = historyOf(tabs, id)
    const common = {
      docId: id,
      projectId,
      projectKey,
      docs,
      readable: layout.readable,
      onReadableChange: (readable: boolean) => setLayout((current) => ({ ...current, readable })),
      compact: !md,
      onReveal: () => reveal(id),
      onToggleBookmark: () => {
        const node = docs.find((doc) => doc.id === id)
        if (node !== undefined) toggleBookmarks([node])
      },
      bookmarked: bookmarked.has(id),
      history: {
        canBack: history.back.length > 0,
        canForward: history.forward.length > 0,
        onBack: () => step(group, -1),
        onForward: () => step(group, 1),
      },
      ...reportStatus(group),
    }
    return group === "main" ? (
      <DocEditorPane
        key={id}
        {...common}
        template={template}
        onTemplateDone={onTemplateDone}
        primary
        onEditor={setMainEditor}
        onSelectionComment={(selection, quote) => {
          setPending({ ...selection, quote })
          showRight("comments")
        }}
        onOpenSide={wide ? () => openSide(id) : undefined}
        onOpenBelow={wide ? () => openSide(id, "down") : undefined}
        onNewSubDoc={() => {
          setSubNew({ parent: id, request: crypto.randomUUID(), forNewRequest: newRequest })
          if (!md) setPhonePane("left")
        }}
        onImportVault={() => setVaultParent(id)}
        focused={focused}
        onToggleFocus={toggleDocFocus}
      />
    ) : (
      <DocEditorPane
        key={id}
        {...common}
        primary={false}
        onEditor={setSideEditor}
        onSplit={{ onClose: closeSplit, onSwap: swap }}
      />
    )
  }

  const tabBar = (group: Group) => {
    const list = group === "main" ? mainTabs : sideTabs
    const active = group === "main" ? docId : (split ?? null)
    const last = group === "side" || !showSplit || tabs.direction === "down"
    return (
      <TabBar
        label={group === "main" ? t`Open documents` : t`Open documents beside`}
        tabs={list}
        activeId={active}
        docs={docs}
        pinned={pinned}
        bookmarked={bookmarked}
        focused={activeGroup === group}
        hrefFor={(tab) => docHref(tab.id, tab.projectKey)}
        onActivate={(tab) => {
          if (group === "side") onSplitChange(tab.id)
          else showInMain(tab.id, tab.projectKey)
          requestPaneCommand(tab.id, "focus")
        }}
        onClose={closeDocTab}
        onCloseOthers={closeOthers}
        onTogglePin={(id) => setTabPinned(id, !pinned.has(id))}
        onToggleBookmark={(doc) => toggleBookmarks([doc])}
        onOpenSide={group === "main" && wide ? (id) => openSide(id) : undefined}
        onOpenBelow={group === "main" && wide ? (id) => openSide(id, "down") : undefined}
        onReveal={(id) => reveal(id)}
        onDropTab={(id, index) => {
          const inSide = (tabs.side ?? []).includes(id)
          if (group === "side" && !inSide) {
            if (id === docId) return
            openSide(id, tabs.direction ?? "right")
          } else if (group === "main" && inSide) {
            onSplitChange(setTabGroup(id, "main") ?? undefined)
          }
          const target = list[index]
          const at = target === undefined ? tabs.tabs.length : tabs.tabs.indexOf(target)
          moveTab(id, at)
        }}
        onNewTab={() => {
          if (group === "side") setQuickSwitcherOpen(true)
          else void navigate({ to: indexHref, search: split === undefined ? {} : { split } })
        }}
        onDragChange={setDragging}
        start={group === "main" && md ? sidebarToggle("left") : undefined}
        end={last && md ? sidebarToggle("right") : undefined}
      />
    )
  }

  const dropZone = (direction: "right" | "down") => (
    <div
      data-testid={direction === "right" ? "split-drop-zone" : "split-drop-zone-down"}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes(TAB_DRAG_TYPE)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = "move"
      }}
      onDrop={(event) => {
        const id = event.dataTransfer.getData(TAB_DRAG_TYPE)
        setDragging(false)
        if (id === "") return
        event.preventDefault()
        openSide(id as DocId, direction)
      }}
      className={`absolute z-20 flex items-center justify-center rounded-md border-2 border-dashed border-accent bg-accent/10 text-sm font-medium text-accent ${
        direction === "right" ? "inset-y-2 end-2 w-1/3" : "inset-x-2 bottom-2 h-1/3"
      }`}
    >
      {direction === "right" ? (
        <Trans>Drop to open to the side</Trans>
      ) : (
        <Trans>Drop to open below</Trans>
      )}
    </div>
  )

  const group = (which: Group) => {
    const id = which === "main" ? docId : (split ?? null)
    return (
      <div
        ref={which === "side" ? splitPaneRef : undefined}
        data-group={which}
        className="flex h-full min-h-0 min-w-0 flex-col"
        onFocusCapture={() => setActiveGroup(which)}
        onPointerDownCapture={() => setActiveGroup(which)}
        {...paneLinks(which)}
      >
        {!focused && md && tabBar(which)}
        <div className="relative min-h-0 flex-1 bg-surface">
          {id === null ? (
            <NewTabView
              onCreate={() => {
                if (!createNote.isPending) createNote.mutate()
              }}
              onClose={
                docId === null && mainTabs.length > 0
                  ? () => {
                      const last = mainTabs.at(-1)
                      if (last !== undefined) showInMain(last.id, last.projectKey)
                    }
                  : undefined
              }
            />
          ) : (
            paneFor(which, id)
          )}
          {which === "main" && dragging && wide && docId !== null && (
            <>
              {dropZone("right")}
              {dropZone("down")}
            </>
          )}
        </div>
      </div>
    )
  }

  const editorArea = showSplit ? (
    <ResizablePanelGroup
      key={tabs.direction ?? "right"}
      orientation={tabs.direction === "down" ? "vertical" : "horizontal"}
      className="min-h-0"
    >
      <ResizablePanel id="docs-group-main" defaultSize="50%" minSize="25%" className="min-w-0">
        {group("main")}
      </ResizablePanel>
      <ResizableHandle withHandle aria-label={t`Resize split panes`} />
      <ResizablePanel id="docs-group-side" defaultSize="50%" minSize="25%" className="min-w-0">
        {group("side")}
      </ResizablePanel>
    </ResizablePanelGroup>
  ) : (
    group("main")
  )

  const statusBar = (
    <StatusBar
      docId={openableDoc}
      editor={activeGroup === "side" && showSplit ? sideEditor : mainEditor}
      view={activeView}
      views={activeCanWrite ? (sourceMode ? ["read", "edit", "source"] : ["read", "edit"]) : []}
      onViewChange={(view) => {
        if (activeDoc !== null && activeDoc !== undefined) setTabView(activeDoc, view)
      }}
      presence={status[activeGroup === "side" && showSplit ? "side" : "main"].presence}
      sync={status[activeGroup === "side" && showSplit ? "side" : "main"].sync}
      onShowBacklinks={() => showRight("backlinks")}
    />
  )

  // Phones: an edge swipe brings in the side pane on that side.
  const onTouchStart = (event: ReactTouchEvent) => {
    const touch = event.touches[0]
    if (touch === undefined || event.touches.length > 1) return
    const fromEdge = touch.clientX < EDGE || touch.clientX > window.innerWidth - EDGE
    touchStart.current = fromEdge ? { x: touch.clientX, y: touch.clientY } : null
  }
  const onTouchEnd = (event: ReactTouchEvent) => {
    const start = touchStart.current
    touchStart.current = null
    const touch = event.changedTouches[0]
    if (start === null || touch === undefined) return
    const dx = touch.clientX - start.x
    if (Math.abs(touch.clientY - start.y) > Math.abs(dx)) return
    if (dx > SWIPE_DISTANCE && start.x < EDGE) setPhonePane("left")
    else if (dx < -SWIPE_DISTANCE && start.x > window.innerWidth - EDGE) setPhonePane("right")
  }

  return (
    <div
      ref={workspaceRef}
      className="flex min-h-0 flex-1 flex-col print:block"
      onKeyDownCapture={onKeyDown}
      onTouchStart={md ? undefined : onTouchStart}
      onTouchEnd={md ? undefined : onTouchEnd}
    >
      {/* The note's own title is a field: this heading names the page for headings navigation. */}
      <h1 className="sr-only">
        {(docId === null ? undefined : docs.find((doc) => doc.id === docId)?.title) || t`Documents`}
      </h1>
      {md ? (
        <ResizablePanelGroup orientation="horizontal" className="min-h-0 flex-1">
          {!focused && layout.leftOpen && (
            <>
              <ResizablePanel
                id="docs-tree"
                defaultSize={`${layout.leftSize}%`}
                minSize={`${TREE_MIN}px`}
                maxSize="45%"
                onResize={(size) => {
                  const next = Math.round(size.asPercentage)
                  if (next >= 10 && next !== layout.leftSize)
                    setLayout((current) => ({ ...current, leftSize: next }))
                }}
                className="min-w-0 bg-recessed"
              >
                <aside aria-label={t`Documents`} className="h-full print:hidden">
                  {leftPane}
                </aside>
              </ResizablePanel>
              <ResizableHandle aria-label={t`Resize file tree`} />
            </>
          )}
          <ResizablePanel id="docs-editor" minSize={`${NOTE_MIN}px`} className="min-w-0">
            <div className="flex h-full min-h-0 flex-col">{editorArea}</div>
          </ResizablePanel>
          {!focused && rightShown && (
            <>
              <ResizableHandle aria-label={t`Resize side panel`} />
              <ResizablePanel
                id="docs-pane"
                defaultSize={`${layout.rightSize}%`}
                minSize={`${PANEL_MIN}px`}
                maxSize="45%"
                onResize={(size) => {
                  const next = Math.round(size.asPercentage)
                  if (next >= 10 && next !== layout.rightSize)
                    setLayout((current) => ({ ...current, rightSize: next }))
                }}
                className="min-w-0 bg-recessed"
              >
                <section aria-label={t`Document panel`} className="h-full print:hidden">
                  {rightPane}
                </section>
              </ResizablePanel>
            </>
          )}
        </ResizablePanelGroup>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          {!focused && (
            <div className="flex h-11 shrink-0 items-center gap-1 border-b border-hairline px-1 print:hidden">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-expanded={phonePane === "left"}
                onClick={() => setPhonePane("left")}
              >
                <ListTree aria-hidden="true" />
                <Trans>Documents</Trans>
              </Button>
              <span className="min-w-0 flex-1" />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-expanded={phonePane === "right"}
                onClick={() => setPhonePane("right")}
              >
                <PanelRight aria-hidden="true" />
                <Trans>Panel</Trans>
              </Button>
            </div>
          )}
          {group("main")}
          <Sheet
            open={phonePane === "left"}
            onOpenChange={(open) => setPhonePane(open ? "left" : null)}
          >
            <SheetContent side="left" className="w-[88vw] max-w-sm gap-0 p-0">
              <SheetHeader className="sr-only">
                <SheetTitle>
                  <Trans>Documents</Trans>
                </SheetTitle>
              </SheetHeader>
              {/* The sheet's close button sits at the end of the tab row: keep the tabs clear of it. */}
              <aside
                aria-label={t`Documents`}
                className="h-full min-h-0 [&_div:has(>[role=tablist])]:pe-12"
              >
                {leftPane}
              </aside>
            </SheetContent>
          </Sheet>
          <Sheet
            open={phonePane === "right"}
            onOpenChange={(open) => setPhonePane(open ? "right" : null)}
          >
            <SheetContent side="right" className="w-[88vw] max-w-sm gap-0 p-0">
              <SheetHeader className="sr-only">
                <SheetTitle>
                  <Trans>Panel</Trans>
                </SheetTitle>
              </SheetHeader>
              <section
                aria-label={t`Document panel`}
                className="h-full min-h-0 [&_div:has(>[role=tablist])]:pe-12"
              >
                {rightPane}
              </section>
            </SheetContent>
          </Sheet>
        </div>
      )}
      {!focused && statusBar}
      <VaultImportDialog
        parentId={vaultParent}
        onOpenChange={(open) => {
          if (!open) setVaultParent(null)
        }}
        hrefFor={hrefFor}
      />
    </div>
  )
}

const samePeople = (a: ReadonlyArray<Collaborator>, b: ReadonlyArray<Collaborator>) =>
  a.length === b.length &&
  a.every((person, index) => person.name === b[index]?.name && person.color === b[index]?.color)

/** The doc a link under `target` opens, when it is a doc of this scope; `null` otherwise. */
const paneDocTarget = (target: EventTarget | null, projectKey: string | null): DocId | null => {
  if (!(target instanceof Element) || target.closest("[data-tab-bar]") !== null) return null
  const link = target.closest("a[href]")
  if (link === null) return null
  const url = new URL(link.getAttribute("href") ?? "", window.location.href)
  if (url.origin !== window.location.origin) return null
  const location = docLocation(url.pathname)
  return location.projectKey === projectKey ? location.docId : null
}

/**
 * Whether a plain click on this link navigates: chips, tabs and links outside a note being edited
 * do; a Markdown link inside an editable note places the caret instead.
 */
const followsOnPlainClick = (target: EventTarget | null) => {
  if (!(target instanceof Element)) return false
  if (target.closest("a[data-link-chip]") !== null) return true
  return target.closest(".ProseMirror[contenteditable='true']") === null
}

/** An empty tab, as Obsidian's: create a note, go to a file, or close the tab. */
const NewTabView = ({
  onCreate,
  onClose,
}: {
  readonly onCreate: () => void
  readonly onClose: (() => void) | undefined
}): ReactNode => {
  const { t } = useLingui()
  const create = useRef<HTMLButtonElement>(null)
  // A new tab takes focus, as an opened note does, unless focus is already in a field elsewhere.
  useEffect(() => {
    const active = document.activeElement
    if (active === null || active === document.body || active.closest("a, button") !== null) {
      create.current?.focus()
    }
  }, [])
  const item =
    "inline-flex items-center gap-2 rounded-md px-2 py-1 text-link hover:bg-tint focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none"
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-sm">
      <p className="mb-2 text-fg-muted">
        <Trans>Select a document to read or edit it.</Trans>
      </p>
      <button ref={create} type="button" className={item} onClick={onCreate}>
        <FilePlus aria-hidden="true" className="size-4" />
        {t`Create new note`}
        <Kbd>{modKey()}+Alt+N</Kbd>
      </button>
      <button type="button" className={item} onClick={() => setQuickSwitcherOpen(true)}>
        <FileSearch aria-hidden="true" className="size-4" />
        {t`Go to file`}
        <Kbd>{modKey()}+O</Kbd>
      </button>
      {onClose !== undefined && (
        <button type="button" className={item} onClick={onClose}>
          <X aria-hidden="true" className="size-4" />
          {t`Close`}
        </button>
      )}
    </div>
  )
}
