/**
 * The workspace's address and its tabs, kept in step: the address always names the doc shown (and
 * `?split=` the one beside it); the tabs, their history, pins, order and the split live in
 * `web-core/docs/tabs`. Opening a doc from another replaces it in its tab, as Obsidian does
 * (`OpenIntent` in `scope.ts`).
 */
import type { DocId } from "@audit/domain/ids"
import { requestPaneCommand } from "@audit/web-core/docs/pane-commands"
import {
  closeTabRemembered,
  docTabsNow,
  groupTabs,
  historyOf,
  moveTab,
  navigateInTab,
  openTab,
  reopenClosedTab,
  setSplitDirection,
  setSplitTab,
  setTabGroup,
  setTabReading,
  stepTab,
  type DocTab,
  type DocTabsState,
} from "@audit/web-core/docs/tabs"
import { docHref } from "@audit/web-core/entity-links"
import { projectsQuery } from "@audit/web-core/queries"
import type { QueryClient } from "@tanstack/solid-query"
import { createEffect, createSignal, on, type Accessor } from "solid-js"
import type { OpenMode } from "./explorer.tsx"
import { type DocsScope, setOpenIntent, takeOpenIntent } from "./scope.ts"

/** A doc's address with the search the workspace keeps. */
export const address = (
  id: string,
  projectSlug: string | null,
  search: { readonly split?: string | undefined; readonly heading?: string | undefined },
): string => {
  const query = new URLSearchParams()
  if (search.split !== undefined) query.set("split", search.split)
  if (search.heading !== undefined) query.set("heading", search.heading)
  const tail = query.toString()
  return tail === "" ? docHref(id, projectSlug) : `${docHref(id, projectSlug)}?${tail}`
}

export const useDocsNavigation = (options: {
  readonly scope: DocsScope
  readonly tabs: Accessor<DocTabsState>
  readonly docId: Accessor<DocId | undefined>
  readonly split: Accessor<DocId | undefined>
  readonly go: (href: string, replace?: boolean) => void
  readonly queryClient: QueryClient
}) => {
  const { docId, split, go } = options
  const slug = options.scope.projectSlug
  const [activePane, setActivePane] = createSignal<"main" | "side">("main")
  const sideActive = () => activePane() === "side" && split() !== undefined
  const activeDocId = () => (sideActive() ? split() : docId())

  // The address moved to a doc: the tabs follow (see `OpenIntent`).
  createEffect(
    on(docId, (id, previous) => {
      if (id === undefined) return
      const intent = takeOpenIntent()
      const tab = { id, projectSlug: slug }
      if (intent === "applied") return
      if (intent === "new-tab" || previous === undefined) openTab(tab)
      else navigateInTab(previous, tab)
      setActivePane("main")
    }),
  )

  // `?split=` shows a doc beside the main one. The split this person left comes back through the
  // doc routes (`restoreSplit`), before the page draws.
  createEffect(
    on([docId, split], ([id, side]) => {
      if (id === undefined || side === undefined) return
      if (!docTabsNow().tabs.some((tab) => tab.id === side))
        openTab({ id: side, projectSlug: slug })
      setSplitTab(side)
    }),
  )

  const openSplit = (id: DocId, direction: "right" | "down") => {
    const main = docId()
    if (!docTabsNow().tabs.some((tab) => tab.id === id)) openTab({ id, projectSlug: slug })
    setSplitDirection(direction)
    setSplitTab(id)
    go(address(main ?? id, slug, { split: id }))
  }

  const closeSplit = () => {
    setSplitTab(null)
    setActivePane("main")
    const main = docId()
    go(main === undefined ? options.scope.home : address(main, slug, {}))
  }

  /** The doc beside becomes the main one and the main one goes beside it. */
  const swap = () => {
    const main = docId()
    const side = split()
    if (main === undefined || side === undefined) return
    setTabGroup(side, "main")
    setSplitTab(main)
    setOpenIntent("applied")
    go(address(side, slug, { split: main }))
  }

  const toggleSplit = () => {
    if (split() !== undefined) {
      closeSplit()
      return
    }
    const main = docId()
    const other = groupTabs(docTabsNow(), "main")
      .filter((tab) => tab.id !== main && tab.projectSlug === slug)
      .toSorted((a, b) => b.lastActive - a.lastActive)[0]
    if (other !== undefined) openSplit(other.id, "right")
  }

  const openDoc = (
    id: string,
    mode: OpenMode,
    more: { readonly projectSlug?: string | null; readonly heading?: string } = {},
  ) => {
    const target = id as DocId
    const projectSlug = more.projectSlug === undefined ? slug : more.projectSlug
    if (mode === "side" && docId() !== undefined && projectSlug === slug) {
      openSplit(target, "right")
      return
    }
    if (mode === "new-tab") setOpenIntent("new-tab")
    go(
      address(target, projectSlug, {
        split: projectSlug === slug ? split() : undefined,
        heading: more.heading,
      }),
    )
    requestPaneCommand(target, "focus")
  }

  const step = (way: -1 | 1) => {
    const id = docId()
    if (id === undefined) return undefined
    const history = historyOf(options.tabs(), id)
    if ((way === -1 ? history.back : history.forward).length === 0) return undefined
    return () => {
      const to = stepTab(id, way)
      if (to === null) return
      setOpenIntent("applied")
      go(address(to, slug, { split: split() }))
    }
  }

  const readingOf = (id: string | undefined) =>
    options.tabs().tabs.find((tab) => tab.id === id)?.reading === true
  const toggleReading = (id: string | undefined) => {
    if (id !== undefined) setTabReading(id as DocId, !readingOf(id))
  }

  const openTabFrom = (tab: DocTab, focusText: boolean) => {
    if (tab.id === docId()) {
      if (focusText) requestPaneCommand(tab.id, "focus")
      return
    }
    setOpenIntent("new-tab")
    go(address(tab.id, tab.projectSlug, { split: tab.projectSlug === slug ? split() : undefined }))
    if (focusText) requestPaneCommand(tab.id, "focus")
  }

  const closeTab = (id: DocId) => {
    const main = docId()
    const before = groupTabs(docTabsNow(), "main")
    closeTabRemembered(id)
    if (id !== main) return
    const index = before.findIndex((tab) => tab.id === id)
    const next = before[index + 1] ?? before[index - 1]
    if (next === undefined) go(options.scope.home)
    else {
      setOpenIntent("applied")
      go(
        address(next.id, next.projectSlug, {
          split: next.projectSlug === slug ? split() : undefined,
        }),
      )
    }
  }

  const closeOthers = (id: DocId) => {
    const pinned = docTabsNow().pinned ?? []
    for (const tab of groupTabs(docTabsNow(), "main")) {
      if (tab.id !== id && !pinned.includes(tab.id)) closeTabRemembered(tab.id)
    }
    const kept = docTabsNow().tabs.find((tab) => tab.id === id)
    if (docId() !== id && kept !== undefined) openTabFrom(kept, false)
  }

  const reopen = () => {
    const tab = reopenClosedTab()
    if (tab === null) return
    setOpenIntent("applied")
    go(address(tab.id, tab.projectSlug, {}))
  }

  /** Moves a tab before another, or last with `null`. */
  const reorder = (id: DocId, before: DocId | null) => {
    const tabs = docTabsNow().tabs
    const from = tabs.findIndex((tab) => tab.id === id)
    const at = before === null ? tabs.length : tabs.findIndex((tab) => tab.id === before)
    if (from < 0 || at < 0) return
    moveTab(id, at > from ? at - 1 : at)
  }

  // A doc opened at another scope's address moves to its own (`/docs/<id>` of a project doc).
  const onMainDetail = (
    detail: { readonly id: string; readonly projectId: string | null } | undefined,
  ) => {
    if (detail === undefined || detail.projectId === options.scope.projectId) return
    const move = (target: string | null) => {
      // The person may have moved on while the projects loaded.
      if (docId() !== detail.id) return
      setOpenIntent("applied")
      const rest = new URLSearchParams(location.search)
      rest.delete("split")
      const tail = rest.toString()
      go(`${docHref(detail.id, target)}${tail === "" ? "" : `?${tail}`}`, true)
    }
    if (detail.projectId === null) return move(null)
    // A doc opened cold at `/docs/<id>`: the project list may not be loaded yet.
    void options.queryClient.ensureQueryData(projectsQuery).then((projects) => {
      const target = projects.find((project) => project.id === detail.projectId)?.slug
      if (target !== undefined) move(target)
    })
  }

  return {
    activePane,
    setActivePane,
    activeDocId,
    sideActive,
    openSplit,
    closeSplit,
    swap,
    toggleSplit,
    openDoc,
    step,
    readingOf,
    toggleReading,
    openTabFrom,
    closeTab,
    closeOthers,
    reopen,
    reorder,
    onMainDetail,
  }
}
