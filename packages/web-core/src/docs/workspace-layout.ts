import type { DocId } from "@audit/domain/ids"
import { createStore, type Readable } from "../store.ts"
import type { TreeOrder } from "./tree.ts"

/** Views of the left side pane, as in Obsidian's left sidebar. */
export const LEFT_VIEWS = ["files", "search", "tags", "bookmarks"] as const
export type LeftView = (typeof LEFT_VIEWS)[number]

/**
 * The core's views of the right side pane: Obsidian's linked views, plus the team's comments and
 * versions. Features add theirs (`registerWebFeature`, `docsSideViews`).
 */
export const RIGHT_VIEWS = [
  "backlinks",
  "outgoing",
  "outline",
  "tags",
  "properties",
  "comments",
  "versions",
] as const
/** A view of the right side pane: the core's, or the id a feature registered. */
export type RightView = (typeof RIGHT_VIEWS)[number] | (string & {})

/** A view a feature adds to the docs workspace's right side pane; the interface draws it by id. */
export interface DocsSideView {
  readonly id: string
  /** Translated when called. */
  readonly label: () => string
  /** A navigation icon's name (`waypoints`), for the tab. */
  readonly icon?: string
  /** Listed right after the view with this id; last without one. */
  readonly after?: string
}

let featureSideViews: ReadonlyArray<DocsSideView> = []
const sideViews = createStore<ReadonlyArray<string>>(RIGHT_VIEWS)

/** Every view of the right side pane, in order: the core's with the features' placed among them. */
export const rightViews: Readable<ReadonlyArray<string>> = sideViews

/** The features' side views by id, for their labels. */
export const docsSideView = (id: string): DocsSideView | undefined =>
  featureSideViews.find((view) => view.id === id)

const publishSideViews = () => {
  const views: Array<string> = [...RIGHT_VIEWS]
  for (const view of featureSideViews) {
    const anchor = view.after === undefined ? -1 : views.indexOf(view.after)
    views.splice(anchor === -1 ? views.length : anchor + 1, 0, view.id)
  }
  sideViews.set(views)
}

/**
 * Adds a feature's side views until the returned function is called. `registerWebFeature` calls
 * it.
 */
export const registerDocsSideViews = (views: ReadonlyArray<DocsSideView>): (() => void) => {
  featureSideViews = [...featureSideViews, ...views]
  publishSideViews()
  return () => {
    if (!views.some((view) => featureSideViews.includes(view))) return
    featureSideViews = featureSideViews.filter((view) => !views.includes(view))
    publishSideViews()
  }
}

export const TREE_SORTS: ReadonlyArray<TreeOrder> = [
  "manual",
  "title-asc",
  "title-desc",
  "updated-desc",
  "updated-asc",
  "created-desc",
  "created-asc",
]

export interface Bookmark {
  readonly id: DocId
  readonly projectSlug: string | null
  readonly title: string
}

/** How one person laid out the docs workspace. Kept per person in this browser. */
export interface WorkspaceLayout {
  readonly leftOpen: boolean
  readonly rightOpen: boolean
  /** Widths of the side panes, in percent of the workspace. */
  readonly leftSize: number
  readonly rightSize: number
  readonly leftView: LeftView
  readonly rightView: RightView
  /** Readable line length: the note's text keeps a comfortable measure instead of filling the pane. */
  readonly readable: boolean
  readonly treeSort: TreeOrder
  /** The file tree follows the active note. */
  readonly autoReveal: boolean
  readonly bookmarks: ReadonlyArray<Bookmark>
}

export const DEFAULT_LAYOUT: WorkspaceLayout = {
  leftOpen: true,
  rightOpen: true,
  leftSize: 20,
  rightSize: 24,
  leftView: "files",
  rightView: "backlinks",
  readable: true,
  treeSort: "manual",
  autoReveal: true,
  bookmarks: [],
}

const oneOf = <T extends string>(options: ReadonlyArray<T>, value: unknown, fallback: T): T =>
  options.find((option) => option === value) ?? fallback

const size = (value: unknown, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) && value >= 10 && value <= 50
    ? value
    : fallback

/** Parses a stored layout; unknown or malformed fields take their defaults. */
export const parseLayout = (raw: string | null): WorkspaceLayout => {
  if (raw === null) return DEFAULT_LAYOUT
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return DEFAULT_LAYOUT
  }
  if (typeof parsed !== "object" || parsed === null) return DEFAULT_LAYOUT
  const field = (name: string): unknown => (name in parsed ? Reflect.get(parsed, name) : undefined)
  const flag = (name: string, fallback: boolean) => {
    const value = field(name)
    return typeof value === "boolean" ? value : fallback
  }
  const bookmarks = field("bookmarks")
  return {
    leftOpen: flag("leftOpen", DEFAULT_LAYOUT.leftOpen),
    rightOpen: flag("rightOpen", DEFAULT_LAYOUT.rightOpen),
    leftSize: size(field("leftSize"), DEFAULT_LAYOUT.leftSize),
    rightSize: size(field("rightSize"), DEFAULT_LAYOUT.rightSize),
    leftView: oneOf(LEFT_VIEWS, field("leftView"), DEFAULT_LAYOUT.leftView),
    rightView: oneOf(sideViews.get(), field("rightView"), DEFAULT_LAYOUT.rightView),
    readable: flag("readable", DEFAULT_LAYOUT.readable),
    treeSort: oneOf(TREE_SORTS, field("treeSort"), DEFAULT_LAYOUT.treeSort),
    autoReveal: flag("autoReveal", DEFAULT_LAYOUT.autoReveal),
    bookmarks: Array.isArray(bookmarks)
      ? bookmarks.filter(
          (item): item is Bookmark =>
            typeof item === "object" &&
            item !== null &&
            "id" in item &&
            "title" in item &&
            "projectSlug" in item &&
            typeof item.id === "string" &&
            typeof item.title === "string" &&
            (typeof item.projectSlug === "string" || item.projectSlug === null),
        )
      : [],
  }
}

/** Adds the doc to the bookmarks, or removes it when it is there already. */
export const toggleBookmarkIn = (layout: WorkspaceLayout, bookmark: Bookmark): WorkspaceLayout => ({
  ...layout,
  bookmarks: layout.bookmarks.some((item) => item.id === bookmark.id)
    ? layout.bookmarks.filter((item) => item.id !== bookmark.id)
    : [...layout.bookmarks, bookmark],
})

let owner: string | null = null
let layout: WorkspaceLayout = DEFAULT_LAYOUT
const listeners = new Set<() => void>()

const keyFor = (person: string) => `audit.docs.layout.${person}`

/** Loads the layout of `person` (the signed-in user id); later reads and writes are theirs. */
const ensure = (person: string): WorkspaceLayout => {
  if (owner !== person) {
    owner = person
    layout =
      typeof localStorage === "undefined"
        ? DEFAULT_LAYOUT
        : parseLayout(localStorage.getItem(keyFor(person)))
  }
  return layout
}

/** Changes the layout of `person` and stores it. */
export const updateLayout = (
  person: string,
  change: (current: WorkspaceLayout) => WorkspaceLayout,
) => {
  const next = change(ensure(person))
  if (next === layout) return
  layout = next
  if (typeof localStorage !== "undefined")
    localStorage.setItem(keyFor(person), JSON.stringify(next))
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** The layout of `person` (the signed-in user id). */
export const workspaceLayoutOf = (person: string): Readable<WorkspaceLayout> => ({
  get: () => ensure(person),
  subscribe,
})
