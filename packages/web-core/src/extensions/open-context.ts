/**
 * What the person has open, as components see it (`context.openContext`, a panel's `open`): the
 * page's project and item, what is selected on it, and the text field they last wrote in. Screens
 * publish what they show while they show it; each publication returns its withdrawal, and the
 * latest publication still standing wins, so a task opened beside a board names the task and
 * closing it names the board's project again. Screens only publish what the person may see.
 */
import type { OpenContext, OpenItem, TextField } from "@audit/component-sdk/web"
import { createStore, type Readable } from "../store.ts"

type Slot = "project" | "item" | "selection" | "field"

interface Entry {
  readonly slot: Slot
  readonly value: OpenItem | ReadonlyArray<OpenItem> | TextField
}

let entries: ReadonlyArray<Entry> = []
let path = "/"
const EMPTY: OpenContext = { path: "/", project: null, item: null, selection: [], field: null }
const store = createStore<OpenContext>(EMPTY)

const sameItem = (a: OpenItem | null, b: OpenItem | null) =>
  a === b || (a !== null && b !== null && a.kind === b.kind && a.id === b.id && a.title === b.title)

const latest = <A>(slot: Slot): A | null => {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]
    if (entry?.slot === slot) return entry.value as A
  }
  return null
}

const publish = () => {
  const previous = store.get()
  const next: OpenContext = {
    path,
    project: latest<OpenItem>("project"),
    item: latest<OpenItem>("item"),
    selection: latest<ReadonlyArray<OpenItem>>("selection") ?? [],
    field: latest<TextField>("field"),
  }
  // Only a real change reaches the panels: a screen publishing the same thing again costs nothing.
  if (
    previous.path === next.path &&
    sameItem(previous.project, next.project) &&
    sameItem(previous.item, next.item) &&
    previous.field === next.field &&
    previous.selection.length === next.selection.length &&
    previous.selection.every((item, index) => sameItem(item, next.selection[index] ?? null))
  )
    return
  store.set(next)
}

const add = (entry: Entry): (() => void) => {
  entries = [...entries, entry]
  publish()
  return () => {
    if (!entries.includes(entry)) return
    entries = entries.filter((candidate) => candidate !== entry)
    publish()
  }
}

/** What is open now, followed live. */
export const openContext: Readable<OpenContext> = store

/** The page's address; the shell sets it on every navigation. */
export const setOpenPath = (next: string): void => {
  path = next
  publish()
}

/** The project the page is in, until the returned function is called. */
export const publishOpenProject = (project: OpenItem): (() => void) =>
  add({ slot: "project", value: project })

/** The item the page (or the pane beside it) shows, until the returned function is called. */
export const publishOpenItem = (item: OpenItem): (() => void) => add({ slot: "item", value: item })

/** What is selected on the page; an empty selection withdraws it. */
export const publishSelection = (items: ReadonlyArray<OpenItem>): (() => void) =>
  items.length === 0 ? () => {} : add({ slot: "selection", value: items })

/**
 * Follows a text field: it becomes the open field when focus enters `element` (at once with
 * `focused`), and stays so until another field takes focus or the returned function is called
 * (the field went away).
 */
export const trackTextField = (
  element: HTMLElement,
  field: TextField,
  focusedNow = false,
): (() => void) => {
  let release: (() => void) | undefined
  const focused = () => {
    if (latest<TextField>("field") === field) return
    release?.()
    release = add({ slot: "field", value: field })
  }
  element.addEventListener("focusin", focused)
  if (focusedNow) focused()
  return () => {
    element.removeEventListener("focusin", focused)
    release?.()
    release = undefined
  }
}

/** Forgets everything (signing out, tests). */
export const resetOpenContext = (): void => {
  entries = []
  path = "/"
  store.set(EMPTY)
}
