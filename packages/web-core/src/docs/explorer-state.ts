/**
 * Which folders of the explorer are open, per person (in this browser) and per project, as
 * Obsidian keeps them across reloads: open and close one, "reveal active note" (open every folder
 * above it), "collapse all". Ids of folders gone from the tree are dropped when the tree is seen.
 */
import type { ProjectId } from "@audit/domain/ids"
import { onPersonChange, personKey } from "../person-storage.ts"
import type { Readable } from "../store.ts"
import { ancestorFolders, type ExplorerTree } from "./tree.ts"

/** Open folder ids by scope: a project's id, or `space` for the workspace's docs. */
export type ExpandState = Readonly<Record<string, ReadonlyArray<string>>>

/** The key of a project's state, or the space's for `null`. */
export const scopeKey = (projectId: ProjectId | null): string => projectId ?? "space"

/** Most folders kept open per scope; the oldest opened are forgotten first. */
export const MAX_EXPANDED = 2000

const NONE: ReadonlySet<string> = new Set()
const sets = new WeakMap<ReadonlyArray<string>, ReadonlySet<string>>()

/** The open folders of `scope`, as a set (one per stored list). */
export const expandedIn = (state: ExpandState, scope: string): ReadonlySet<string> => {
  const list = state[scope]
  if (list === undefined) return NONE
  let set = sets.get(list)
  if (set === undefined) {
    set = new Set(list)
    sets.set(list, set)
  }
  return set
}

const withList = (state: ExpandState, scope: string, list: ReadonlyArray<string>): ExpandState => {
  if (list.length > 0) return { ...state, [scope]: list.slice(-MAX_EXPANDED) }
  const { [scope]: _dropped, ...rest } = state
  return rest
}

/** Opens or closes one folder. */
export const setExpandedIn = (
  state: ExpandState,
  scope: string,
  id: string,
  open: boolean,
): ExpandState => {
  const list = state[scope] ?? []
  if (list.includes(id) === open) return state
  return withList(state, scope, open ? [...list, id] : list.filter((other) => other !== id))
}

/** Opens every folder above `id`, so its row shows: Obsidian's "Reveal file in navigation". */
export const revealIn = (
  state: ExpandState,
  scope: string,
  tree: ExplorerTree,
  id: string,
): ExpandState => {
  const list = state[scope] ?? []
  const missing = ancestorFolders(tree, id).filter((folder) => !list.includes(folder))
  return missing.length === 0 ? state : withList(state, scope, [...list, ...missing.toReversed()])
}

/** Closes every folder of `scope`. */
export const collapseAllIn = (state: ExpandState, scope: string): ExpandState =>
  state[scope] === undefined ? state : withList(state, scope, [])

/** Forgets open folders `tree` no longer holds (deleted, moved away, no longer visible). */
export const pruneIn = (state: ExpandState, scope: string, tree: ExplorerTree): ExpandState => {
  const list = state[scope]
  if (list === undefined) return state
  const kept = list.filter((id) => tree.items.get(id)?.kind === "folder")
  return kept.length === list.length ? state : withList(state, scope, kept)
}

/** A stored state, keeping only lists of strings. */
export const parseExpanded = (raw: string | null): ExpandState => {
  try {
    const parsed: unknown = JSON.parse(raw ?? "{}")
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {}
    return Object.fromEntries(
      Object.entries(parsed).flatMap(([scope, list]) =>
        Array.isArray(list) && list.every((id) => typeof id === "string")
          ? [[scope, list as ReadonlyArray<string>]]
          : [],
      ),
    )
  } catch {
    return {}
  }
}

const storageKey = () => personKey("audit.docExplorer")

let state: ExpandState | null = null
const listeners = new Set<() => void>()

const current = (): ExpandState => {
  state ??=
    typeof localStorage === "undefined" ? {} : parseExpanded(localStorage.getItem(storageKey()))
  return state
}

const commit = (next: ExpandState) => {
  if (next === current()) return
  state = next
  try {
    localStorage.setItem(storageKey(), JSON.stringify(next))
  } catch {
    // Storage full or unavailable: the folders stay open for this session.
  }
  for (const listener of listeners) listener()
}

onPersonChange(() => {
  state = null
  for (const listener of listeners) listener()
})

/** The signed-in person's open folders, every scope. */
export const explorerExpanded: Readable<ExpandState> = {
  get: current,
  subscribe: (listener) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
}

export const setFolderExpanded = (scope: string, id: string, open: boolean): void =>
  commit(setExpandedIn(current(), scope, id, open))

/** Opens the folders above `id`; the interface then scrolls its row into view and selects it. */
export const revealInExplorer = (scope: string, tree: ExplorerTree, id: string): void =>
  commit(revealIn(current(), scope, tree, id))

export const collapseAll = (scope: string): void => commit(collapseAllIn(current(), scope))

export const pruneExpanded = (scope: string, tree: ExplorerTree): void =>
  commit(pruneIn(current(), scope, tree))
