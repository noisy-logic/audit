import { useSyncExternalStore } from "react"
import type { DocId } from "@audit/domain/ids"
import type { TreeOrder } from "@audit/web-core/docs/tree"

/** Views of the left side pane, as in Obsidian's left sidebar. */
export const LEFT_VIEWS = ["files", "search", "tags", "bookmarks"] as const
export type LeftView = (typeof LEFT_VIEWS)[number]

/** Views of the right side pane: Obsidian's linked views, plus the team's comments and versions. */
export const RIGHT_VIEWS = [
  "backlinks",
  "outgoing",
  "outline",
  "tags",
  "properties",
  "graph",
  "comments",
  "versions",
] as const
export type RightView = (typeof RIGHT_VIEWS)[number]

export const TREE_SORTS: ReadonlyArray<TreeOrder> = [
  "manual",
  "title-asc",
  "title-desc",
  "updated-desc",
  "updated-asc",
]

export interface Bookmark {
  readonly id: DocId
  readonly projectKey: string | null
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
    rightView: oneOf(RIGHT_VIEWS, field("rightView"), DEFAULT_LAYOUT.rightView),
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
            "projectKey" in item &&
            typeof item.id === "string" &&
            typeof item.title === "string" &&
            (typeof item.projectKey === "string" || item.projectKey === null),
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

/** The layout of `person`, re-rendering when it changes. */
export const useWorkspaceLayout = (person: string): WorkspaceLayout =>
  useSyncExternalStore(
    subscribe,
    () => ensure(person),
    () => DEFAULT_LAYOUT,
  )
