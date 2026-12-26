import { useSyncExternalStore } from "react"
import type { DocId } from "@audit/domain/ids"
import { onPersonChange, personKey } from "@audit/web-core/person-storage"

export const MAX_TABS = 12
/** The signed-in person's tabs. */
const storageKey = () => personKey("audit.docTabs")

export interface DocTab {
  readonly id: DocId
  readonly projectKey: string | null
  /** Reading mode is per tab; writers start in editing, read-only users are always in reading. */
  readonly reading: boolean
  /**
   * Source mode (the doc's Markdown in CodeMirror) instead of live preview. Shown only while the
   * workspace and the person both allow it; reading mode wins over it.
   */
  readonly source?: boolean
  /** Monotonic activation stamp; the smallest value is evicted when the cap is reached. */
  readonly lastActive: number
}

export interface DocTabsState {
  readonly tabs: ReadonlyArray<DocTab>
  /**
   * The tab shown in the right pane of the split, restored when the docs page opens again.
   * Always one of `tabs`; closing that tab ends the split.
   */
  readonly split: DocId | null
  /**
   * A doc about to open in place of the tab `from` (a link or the quick switcher opening in the
   * current tab). The docs page opens the doc once the route has moved to it, which applies the
   * replacement, so the tab swap can never run ahead of the navigation. Not stored.
   */
  readonly pendingReplace?: PendingReplace | null
  /** Back and forward history of each tab, keyed by the doc the tab shows now. */
  readonly history?: Readonly<Record<string, TabHistory>>
  /** Pinned tabs: links followed in them open in a new tab instead of replacing them. */
  readonly pinned?: ReadonlyArray<DocId>
  /** Tabs of the second tab group (the split); `split` is the one shown there. */
  readonly side?: ReadonlyArray<DocId>
  /** Where the second tab group sits: beside the main one, or below it. */
  readonly direction?: SplitDirection
  /** Recently closed tabs, newest first, for reopening. */
  readonly closed?: ReadonlyArray<ClosedTab>
}

export type SplitDirection = "right" | "down"

export interface TabHistory {
  readonly back: ReadonlyArray<DocId>
  readonly forward: ReadonlyArray<DocId>
}

export interface ClosedTab {
  readonly id: DocId
  readonly projectKey: string | null
}

/** How many docs each tab remembers in each direction, and how many closed tabs are kept. */
export const HISTORY_LIMIT = 50
export const CLOSED_LIMIT = 10

export interface PendingReplace {
  readonly from: DocId | null
  readonly to: DocId
}

export const EMPTY_TABS: DocTabsState = { tabs: [], split: null }

/** Keeps only the entries of `ids` that are open tabs; the same array when nothing goes. */
const keepOpen = (
  ids: ReadonlyArray<DocId> | undefined,
  open: ReadonlySet<string>,
): ReadonlyArray<DocId> => {
  if (ids === undefined) return []
  return ids.every((id) => open.has(id)) ? ids : ids.filter((id) => open.has(id))
}

const replace = (state: DocTabsState, tabs: ReadonlyArray<DocTab>): DocTabsState => {
  const open = new Set<string>(tabs.map((tab) => tab.id))
  const history: Record<string, TabHistory> = {}
  for (const [id, entry] of Object.entries(state.history ?? {})) {
    if (open.has(id)) history[id] = entry
  }
  const side = keepOpen(state.side, open)
  const split = open.has(state.split ?? "") ? state.split : null
  return {
    tabs,
    // The split shows a tab of the second group; without one the split has ended.
    split: split !== null && (side.length === 0 || side.includes(split)) ? split : null,
    pendingReplace: state.pendingReplace ?? null,
    history,
    pinned: keepOpen(state.pinned, open),
    side: split === null ? [] : side,
    direction: state.direction ?? "right",
    closed: state.closed ?? [],
  }
}

/**
 * Shows `id` in the second tab group (it must be an open tab), moving it there, or ends the split
 * with `null`, moving the second group's tabs back to the main one.
 */
export const setSplitIn = (state: DocTabsState, id: DocId | null): DocTabsState => {
  if (id === null) return { ...state, split: null, side: [] }
  if (!state.tabs.some((tab) => tab.id === id)) return state
  const side = state.side ?? []
  return { ...state, split: id, side: side.includes(id) ? side : [...side, id] }
}

/**
 * Moves a tab to the main group or the second one. Leaving the second group, the split shows its
 * neighbour there, or ends when it was the last.
 */
export const setTabGroupIn = (
  state: DocTabsState,
  id: DocId,
  group: "main" | "side",
): DocTabsState => {
  if (!state.tabs.some((tab) => tab.id === id)) return state
  if (group === "side") return setSplitIn(state, id)
  const side = state.side ?? []
  if (!side.includes(id)) return state
  const rest = side.filter((other) => other !== id)
  if (state.split !== id) return { ...state, side: rest }
  const index = side.indexOf(id)
  const next = rest[Math.min(index, rest.length - 1)] ?? null
  return { ...state, side: next === null ? [] : rest, split: next }
}

/** Places the second tab group beside (`right`) or below (`down`) the main one. */
export const setDirectionIn = (state: DocTabsState, direction: SplitDirection): DocTabsState =>
  state.direction === direction ? state : { ...state, direction }

/** Pins or unpins a tab. */
export const setPinnedIn = (state: DocTabsState, id: DocId, pinned: boolean): DocTabsState => {
  const current = state.pinned ?? []
  if (current.includes(id) === pinned || !state.tabs.some((tab) => tab.id === id)) return state
  return { ...state, pinned: pinned ? [...current, id] : current.filter((other) => other !== id) }
}

/** The tabs of one group, in tab order: `main` (not in the split) or `side`. */
export const groupTabs = (state: DocTabsState, group: "main" | "side"): ReadonlyArray<DocTab> => {
  const side = new Set<string>(state.side ?? [])
  return state.tabs.filter((tab) => side.has(tab.id) === (group === "side"))
}

/** The history of the tab showing `id`; empty when it has none. */
export const historyOf = (state: DocTabsState, id: DocId | null): TabHistory =>
  (id === null ? undefined : state.history?.[id]) ?? { back: [], forward: [] }

/** Renames a tab from `from` to `to` in the history, pinned, side and split bookkeeping. */
const retarget = (
  state: DocTabsState,
  from: DocId,
  to: DocId,
  history: TabHistory,
): DocTabsState => {
  const { [from]: _dropped, ...rest } = state.history ?? {}
  const swap = (ids: ReadonlyArray<DocId> | undefined) =>
    (ids ?? []).map((id) => (id === from ? to : id))
  return {
    ...state,
    history: { ...rest, [to]: history },
    pinned: swap(state.pinned),
    side: swap(state.side),
    split: state.split === from ? to : state.split,
  }
}

/**
 * Follows a link from the tab showing `fromId` to `to`, the way Obsidian navigates inside a tab:
 * the tab shows `to` and remembers `fromId` for Back. A `to` that is already open is activated; a
 * pinned tab, or no tab at all, opens `to` in a new tab next to it instead.
 */
export const navigateInTabIn = (
  state: DocTabsState,
  fromId: DocId | null,
  tab: { readonly id: DocId; readonly projectKey: string | null },
  now: number,
): DocTabsState => {
  if (state.tabs.some((candidate) => candidate.id === tab.id)) return openTabIn(state, tab, now)
  const index = state.tabs.findIndex((candidate) => candidate.id === fromId)
  if (fromId === null || index < 0) return openTabIn(state, tab, now)
  if ((state.pinned ?? []).includes(fromId)) {
    const opened = openTabIn(state, tab, now)
    const at = opened.tabs.findIndex((candidate) => candidate.id === tab.id)
    const inSide = (state.side ?? []).includes(fromId)
    const moved = moveTabIn(opened, tab.id, at > index ? index + 1 : at)
    return inSide ? { ...moved, side: [...(moved.side ?? []), tab.id] } : moved
  }
  const previous = historyOf(state, fromId)
  const history: TabHistory = {
    back: [...previous.back, fromId].slice(-HISTORY_LIMIT),
    forward: [],
  }
  return replaceTabIn(retarget(state, fromId, tab.id, history), fromId, tab, now)
}

/**
 * Steps the tab showing `id` back (`-1`) or forward (`1`) in its history. Answers the doc the tab
 * shows afterwards, or `null` when there is nothing that way. A doc already open in another tab is
 * activated there instead, leaving this tab's history alone.
 */
export const stepTabIn = (
  state: DocTabsState,
  id: DocId,
  step: -1 | 1,
  now: number,
): { readonly state: DocTabsState; readonly to: DocId | null } => {
  const tab = state.tabs.find((candidate) => candidate.id === id)
  const history = historyOf(state, id)
  const to = step === -1 ? history.back.at(-1) : history.forward.at(-1)
  if (tab === undefined || to === undefined) return { state, to: null }
  if (state.tabs.some((candidate) => candidate.id === to)) {
    return { state: activateIn(state, to, now), to }
  }
  const next: TabHistory =
    step === -1
      ? { back: history.back.slice(0, -1), forward: [...history.forward, id] }
      : { back: [...history.back, id], forward: history.forward.slice(0, -1) }
  const moved = retarget(state, id, to, next)
  return {
    state: replace(
      moved,
      moved.tabs.map((candidate) =>
        candidate.id === id ? { ...candidate, id: to, lastActive: now } : candidate,
      ),
    ),
    to,
  }
}

/** Closes a tab and remembers it for reopening. */
export const closeAndRememberIn = (state: DocTabsState, id: DocId): DocTabsState => {
  const tab = state.tabs.find((candidate) => candidate.id === id)
  const closed = closeTabIn(state, id)
  if (tab === undefined) return closed
  const remembered: ClosedTab = { id: tab.id, projectKey: tab.projectKey }
  return {
    ...closed,
    closed: [remembered, ...(closed.closed ?? []).filter((entry) => entry.id !== id)].slice(
      0,
      CLOSED_LIMIT,
    ),
  }
}

/** Takes the most recently closed tab that is not open again; `null` when there is none. */
export const takeClosedIn = (
  state: DocTabsState,
): { readonly state: DocTabsState; readonly tab: ClosedTab | null } => {
  const open = new Set<string>(state.tabs.map((tab) => tab.id))
  const remaining = (state.closed ?? []).filter((entry) => !open.has(entry.id))
  const [tab, ...rest] = remaining
  return { state: { ...state, closed: rest }, tab: tab ?? null }
}

/** Asks that the next opening of `to` take the slot of the tab `from` (see `pendingReplace`). */
export const requestReplaceIn = (
  state: DocTabsState,
  from: DocId | null,
  to: DocId,
): DocTabsState => ({ ...state, pendingReplace: { from, to } })

/**
 * Opens a tab, or activates it when it is already open. Evicts the least recently active tab at the
 * cap. Opening the doc a replacement was requested for applies that replacement instead.
 */
export const openTabIn = (
  state: DocTabsState,
  tab: { readonly id: DocId; readonly projectKey: string | null; readonly reading?: boolean },
  now: number,
): DocTabsState => {
  const pending = state.pendingReplace ?? null
  if (pending !== null && pending.to === tab.id) {
    return replaceTabIn({ ...state, pendingReplace: null }, pending.from, tab, now)
  }
  const existing = state.tabs.find((candidate) => candidate.id === tab.id)
  if (existing !== undefined) {
    return replace(
      state,
      state.tabs.map((candidate) =>
        candidate.id === tab.id ? { ...candidate, lastActive: now } : candidate,
      ),
    )
  }
  const kept =
    state.tabs.length >= MAX_TABS
      ? state.tabs.filter((candidate) => candidate.id !== leastRecent(state.tabs)?.id)
      : state.tabs
  return replace(state, [
    ...kept,
    { id: tab.id, projectKey: tab.projectKey, reading: tab.reading ?? false, lastActive: now },
  ])
}

const leastRecent = (tabs: ReadonlyArray<DocTab>): DocTab | undefined =>
  tabs.reduce<DocTab | undefined>(
    (min, tab) => (min === undefined || tab.lastActive < min.lastActive ? tab : min),
    undefined,
  )

export const closeTabIn = (state: DocTabsState, id: DocId): DocTabsState =>
  replace(
    state,
    state.tabs.filter((tab) => tab.id !== id),
  )

/**
 * Opens `tab` in place of the tab `fromId` (same slot, reading mode reset), the way a link opens
 * in the current tab. A target that is already open is activated instead; without a `fromId` tab
 * this is `openTabIn`.
 */
export const replaceTabIn = (
  state: DocTabsState,
  fromId: DocId | null,
  tab: { readonly id: DocId; readonly projectKey: string | null },
  now: number,
): DocTabsState => {
  const index = state.tabs.findIndex((candidate) => candidate.id === fromId)
  if (index < 0 || state.tabs.some((candidate) => candidate.id === tab.id)) {
    return openTabIn(state, tab, now)
  }
  return replace(
    state,
    state.tabs.map((candidate, at) =>
      at === index
        ? { id: tab.id, projectKey: tab.projectKey, reading: false, lastActive: now }
        : candidate,
    ),
  )
}

/** Moves a tab to `toIndex`, clamped to the bounds of the list. */
export const moveTabIn = (state: DocTabsState, id: DocId, toIndex: number): DocTabsState => {
  const from = state.tabs.findIndex((tab) => tab.id === id)
  if (from < 0) return state
  const next = [...state.tabs]
  const [moved] = next.splice(from, 1)
  if (moved === undefined) return state
  next.splice(Math.max(0, Math.min(toIndex, next.length)), 0, moved)
  return replace(state, next)
}

export const activateIn = (state: DocTabsState, id: DocId, now: number): DocTabsState =>
  replace(
    state,
    state.tabs.map((tab) => (tab.id === id ? { ...tab, lastActive: now } : tab)),
  )

export const setReadingIn = (state: DocTabsState, id: DocId, reading: boolean): DocTabsState =>
  replace(
    state,
    state.tabs.map((tab) => (tab.id === id ? { ...tab, reading } : tab)),
  )

/** Turns source mode on or off for one tab; turning it on leaves reading mode. */
export const setSourceIn = (state: DocTabsState, id: DocId, source: boolean): DocTabsState =>
  replace(
    state,
    state.tabs.map((tab) =>
      tab.id === id ? { ...tab, source, reading: source ? false : tab.reading } : tab,
    ),
  )

/** Returns every source-mode tab to live preview (the workspace switch was turned off). */
export const clearSourceIn = (state: DocTabsState): DocTabsState =>
  state.tabs.some((tab) => tab.source === true)
    ? replace(
        state,
        state.tabs.map((tab) => ({ ...tab, source: false })),
      )
    : state

/** Where focus goes after closing `id`: the right neighbour, else the left, else `null` (the index). */
export const neighbourAfterClose = (tabs: ReadonlyArray<DocTab>, id: DocId): DocId | null => {
  const index = tabs.findIndex((tab) => tab.id === id)
  if (index < 0) return null
  return tabs[index + 1]?.id ?? tabs[index - 1]?.id ?? null
}

const isTab = (value: unknown): value is DocTab => {
  if (typeof value !== "object" || value === null) return false
  const tab = value as Record<string, unknown>
  return (
    typeof tab.id === "string" &&
    (typeof tab.projectKey === "string" || tab.projectKey === null) &&
    typeof tab.reading === "boolean" &&
    (tab.source === undefined || typeof tab.source === "boolean") &&
    typeof tab.lastActive === "number"
  )
}

/** Parses the stored value; anything malformed becomes an empty tab list. */
export const parseTabs = (raw: string | null): DocTabsState => {
  if (raw === null) return EMPTY_TABS
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== "object" || parsed === null) return EMPTY_TABS
    if (!("tabs" in parsed) || !Array.isArray(parsed.tabs)) return EMPTY_TABS
    const tabs = parsed.tabs
      .filter(isTab)
      .map((tab) => ({ ...tab, id: tab.id as DocId }))
      .slice(0, MAX_TABS)
    const split = "split" in parsed && typeof parsed.split === "string" ? parsed.split : null
    const base: DocTabsState = {
      tabs,
      split: tabs.some((tab) => tab.id === split) ? (split as DocId) : null,
    }
    const open = new Set<string>(tabs.map((tab) => tab.id))
    const ids = (value: unknown): ReadonlyArray<DocId> =>
      Array.isArray(value)
        ? value.filter((id): id is DocId => typeof id === "string" && open.has(id))
        : []
    const history: Record<string, TabHistory> = {}
    if ("history" in parsed && typeof parsed.history === "object" && parsed.history !== null) {
      for (const [id, entry] of Object.entries(parsed.history)) {
        if (!open.has(id) || typeof entry !== "object" || entry === null) continue
        const list = (value: unknown) =>
          Array.isArray(value)
            ? value.filter((item): item is DocId => typeof item === "string").slice(-HISTORY_LIMIT)
            : []
        history[id] = {
          back: list("back" in entry ? entry.back : undefined),
          forward: list("forward" in entry ? entry.forward : undefined),
        }
      }
    }
    const closed =
      "closed" in parsed && Array.isArray(parsed.closed)
        ? parsed.closed
            .filter(
              (entry): entry is ClosedTab =>
                typeof entry === "object" &&
                entry !== null &&
                "id" in entry &&
                "projectKey" in entry &&
                typeof entry.id === "string" &&
                open.has(entry.id) === false &&
                (typeof entry.projectKey === "string" || entry.projectKey === null),
            )
            .slice(0, CLOSED_LIMIT)
        : []
    const side = base.split === null ? [] : ids("side" in parsed ? parsed.side : undefined)
    return {
      ...base,
      history,
      pinned: ids("pinned" in parsed ? parsed.pinned : undefined),
      // Stored before the second group existed: the split doc alone makes it up.
      side: base.split !== null && !side.includes(base.split) ? [...side, base.split] : side,
      direction: "direction" in parsed && parsed.direction === "down" ? "down" : "right",
      closed,
    }
  } catch {
    return EMPTY_TABS
  }
}

const readStored = (): DocTabsState =>
  typeof localStorage === "undefined" ? EMPTY_TABS : parseTabs(localStorage.getItem(storageKey()))

let state: DocTabsState | null = null
const listeners = new Set<() => void>()
let clock = 0

const current = (): DocTabsState => {
  state ??= readStored()
  return state
}

const commit = (next: DocTabsState) => {
  state = next
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(
      storageKey(),
      JSON.stringify({
        tabs: next.tabs,
        split: next.split,
        history: next.history,
        pinned: next.pinned,
        side: next.side,
        direction: next.direction,
        closed: next.closed,
      }),
    )
  }
  for (const listener of listeners) listener()
}

const stamp = () => {
  clock = Math.max(clock + 1, Date.now())
  return clock
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const openTab = (tab: {
  readonly id: DocId
  readonly projectKey: string | null
  readonly reading?: boolean
}) => commit(openTabIn(current(), tab, stamp()))

export const closeTab = (id: DocId) => commit(closeTabIn(current(), id))

/**
 * Opens `to` in place of the tab `fromId` once the docs page shows it: call before navigating to
 * `to`, whose opening by the docs page then takes the slot (see `pendingReplace`).
 */
export const requestReplace = (fromId: DocId | null, to: DocId) =>
  commit(requestReplaceIn(current(), fromId, to))

export const moveTab = (id: DocId, toIndex: number) => commit(moveTabIn(current(), id, toIndex))

export const activateTab = (id: DocId) => commit(activateIn(current(), id, stamp()))

export const setTabReading = (id: DocId, reading: boolean) =>
  commit(setReadingIn(current(), id, reading))

export const setTabSource = (id: DocId, source: boolean) =>
  commit(setSourceIn(current(), id, source))

/** Shows a tab's doc in reading view, live preview (`edit`) or source mode. */
export const setTabView = (id: DocId, view: "read" | "edit" | "source") => {
  const sourced = setSourceIn(current(), id, view === "source")
  commit(view === "source" ? sourced : setReadingIn(sourced, id, view === "read"))
}

/** The view a tab shows, given what the person may do with its doc. */
export const viewOf = (
  tab: DocTab | undefined,
  canWrite: boolean,
  sourceMode: boolean,
): "read" | "edit" | "source" => {
  if (!canWrite || tab?.reading === true) return "read"
  return sourceMode && tab?.source === true ? "source" : "edit"
}

/** The state right now, outside React (effects that must not re-run on every tab change). */
export const docTabsNow = (): DocTabsState => current()

export const clearTabSources = () => {
  const before = current()
  const next = clearSourceIn(before)
  if (next !== before) commit(next)
}

/** Remembers `id` as the doc shown in the split, or ends the split with `null`. */
export const setSplitTab = (id: DocId | null) => {
  const before = current()
  if (before.split === id && (id === null || (before.side ?? []).includes(id))) return
  const next = setSplitIn(before, id)
  if (next !== before) commit(next)
}

/** Moves a tab between the groups; answers the doc the split shows afterwards. */
export const setTabGroup = (id: DocId, group: "main" | "side"): DocId | null => {
  const next = setTabGroupIn(current(), id, group)
  if (next !== current()) commit(next)
  return next.split
}

export const setSplitDirection = (direction: SplitDirection) => {
  const next = setDirectionIn(current(), direction)
  if (next !== current()) commit(next)
}

export const setTabPinned = (id: DocId, pinned: boolean) => {
  const next = setPinnedIn(current(), id, pinned)
  if (next !== current()) commit(next)
}

/** The tab showing `fromId` follows a link to `tab` (see `navigateInTabIn`). */
export const navigateInTab = (
  fromId: DocId | null,
  tab: { readonly id: DocId; readonly projectKey: string | null },
) => commit(navigateInTabIn(current(), fromId, tab, stamp()))

/** Steps the tab showing `id` through its history; answers the doc it shows then, or `null`. */
export const stepTab = (id: DocId, step: -1 | 1): DocId | null => {
  const { state: next, to } = stepTabIn(current(), id, step, stamp())
  if (to !== null) commit(next)
  return to
}

/** Closes a tab, keeping it for `reopenClosedTab`. */
export const closeTabRemembered = (id: DocId) => commit(closeAndRememberIn(current(), id))

/** Reopens the most recently closed tab; answers it, or `null` when there is none. */
export const reopenClosedTab = (): ClosedTab | null => {
  const { state: next, tab } = takeClosedIn(current())
  if (tab === null) return null
  commit(openTabIn(next, tab, stamp()))
  return tab
}

/** The open tabs, in tab order. Re-renders on every change. */
export const useDocTabs = (): DocTabsState =>
  useSyncExternalStore(subscribe, current, () => EMPTY_TABS)

/**
 * Source-mode edits not yet written to the doc: the text, and the doc's Markdown it was written
 * against (so others' later edits can be merged into it). Kept per doc, beside the tabs and in
 * local storage, so leaving source mode, closing the tab or reloading never loses them; only a
 * save or the person's explicit Discard clears them.
 */
export interface UnsavedSource {
  readonly base: string
  readonly text: string
}

/** The signed-in person's unsaved edits; signing out removes them (see `person-storage.ts`). */
const unsavedKey = () => personKey("audit.unsavedSource")

/** Parses the stored value; malformed entries are dropped. */
export const parseUnsaved = (raw: string | null): Readonly<Record<string, UnsavedSource>> => {
  if (raw === null) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== "object" || parsed === null) return {}
    const kept: Record<string, UnsavedSource> = {}
    for (const [id, value] of Object.entries(parsed)) {
      if (
        typeof value === "object" &&
        value !== null &&
        "base" in value &&
        "text" in value &&
        typeof value.base === "string" &&
        typeof value.text === "string"
      ) {
        kept[id] = { base: value.base, text: value.text }
      }
    }
    return kept
  } catch {
    return {}
  }
}

let unsaved: Readonly<Record<string, UnsavedSource>> | null = null
const unsavedListeners = new Set<() => void>()

// Another person signed in: read their tabs and edits instead.
onPersonChange(() => {
  state = null
  unsaved = null
  for (const listener of listeners) listener()
  for (const listener of unsavedListeners) listener()
})

const currentUnsaved = () => {
  unsaved ??=
    typeof localStorage === "undefined" ? {} : parseUnsaved(localStorage.getItem(unsavedKey()))
  return unsaved
}

/** Keeps (or with `null`, clears) a doc's unsaved source-mode edits. */
export const setUnsavedSource = (id: DocId, value: UnsavedSource | null) => {
  const { [id]: previous, ...rest } = currentUnsaved()
  if (value === null && previous === undefined) return
  unsaved = value === null ? rest : { ...rest, [id]: value }
  if (typeof localStorage !== "undefined")
    localStorage.setItem(unsavedKey(), JSON.stringify(unsaved))
  for (const listener of unsavedListeners) listener()
}

export const unsavedSourceOf = (id: DocId): UnsavedSource | null => currentUnsaved()[id] ?? null

/** A doc's unsaved source-mode edits, re-rendering when they change. */
export const useUnsavedSource = (id: DocId): UnsavedSource | null =>
  useSyncExternalStore(
    (listener) => {
      unsavedListeners.add(listener)
      return () => {
        unsavedListeners.delete(listener)
      }
    },
    () => unsavedSourceOf(id),
    () => null,
  )
