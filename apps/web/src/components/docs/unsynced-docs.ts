import { t } from "@lingui/core/macro"
import { HocuspocusProvider, WebSocketStatus } from "@hocuspocus/provider"
import { toast } from "sonner"
import * as Y from "yjs"
import { CHANGES_NOT_SAVED } from "@audit/contracts/collab"
import { isOnline, subscribeOnline } from "../../lib/connection.ts"

/**
 * The live copies of the docs this tab has open, and of the docs it left with edits the server has
 * not confirmed yet. A doc's Yjs document and its Hocuspocus connection outlive the editor: leaving
 * the doc (another doc, another page, a closed tab or split) while edits wait keeps them in this
 * tab's memory, opening the doc again picks them up, and they go once the server confirmed every
 * edit. Nothing is written to disk, so a private doc leaves no copy on a shared device: closing or
 * reloading the browser tab loses those edits, so the browser asks first.
 */

/** What an open editor learns about its doc's connection. */
export interface LiveDocHandlers {
  /** The server refused the connection: this person can no longer open the doc. */
  readonly onFailed: () => void
  /** The server refused this person's edits. */
  readonly onUnsaved: () => void
}

export interface LiveDoc {
  readonly docId: string
  readonly ydoc: Y.Doc
  readonly provider: HocuspocusProvider
}

interface Entry extends LiveDoc {
  /** Editors showing the doc now; none means it is only kept for its waiting edits. */
  readonly editors: Set<LiveDocHandlers>
  /** Title to name the doc by when its kept edits cannot be saved. */
  title: string
  connected: boolean
  /** Edits made in this tab that the server has not confirmed. */
  edited: boolean
  /** The server refused this person's edits: they will never be confirmed. */
  refused: boolean
}

/** Connects a doc's Yjs document to the server; replaced in tests. */
export type Connect = (docId: string, ydoc: Y.Doc) => HocuspocusProvider

/** Hocuspocus endpoint on the page's own origin; the session cookie authenticates it. */
const collabUrl = () => {
  const scheme = window.location.protocol === "https:" ? "wss" : "ws"
  return `${scheme}://${window.location.host}/collab`
}

const connectToServer: Connect = (docId, ydoc) =>
  new HocuspocusProvider({ url: collabUrl(), name: `doc:${docId}`, document: ydoc })

const entries = new Map<string, Entry>()
/** Docs whose edits only this tab holds: the connection is down or still handshaking. */
const held = new Set<string>()
const listeners = new Set<() => void>()
let stopWatchingConnection: (() => void) | undefined

const warn = (event: BeforeUnloadEvent) => {
  if (held.size === 0) return
  event.preventDefault()
  // Older browsers ask only when a return value is set.
  event.returnValue = ""
}

const emit = () => {
  for (const listener of listeners) listener()
}

const setHeld = (docId: string, value: boolean) => {
  const before = held.size
  if (value) held.add(docId)
  else held.delete(docId)
  if (before === held.size) return
  if (before === 0) window.addEventListener("beforeunload", warn)
  if (held.size === 0) window.removeEventListener("beforeunload", warn)
  emit()
}

/** Edits made in this tab still wait for the server, which has not refused them. */
const waiting = (entry: Entry) =>
  entry.edited && entry.provider.hasUnsyncedChanges && !entry.refused

const drop = (entry: Entry) => {
  if (entries.get(entry.docId) !== entry) return
  entries.delete(entry.docId)
  setHeld(entry.docId, false)
  entry.provider.destroy()
  entry.ydoc.destroy()
  if (entries.size === 0) {
    stopWatchingConnection?.()
    stopWatchingConnection = undefined
  }
}

/**
 * Brings a doc's state up to date: an edit waiting while the connection is down (or still
 * handshaking) is held by this tab only; an edit waiting on an open connection is on its way and
 * does not count, so a quick reload while online never asks. A doc nobody shows goes once the
 * server confirmed its edits.
 */
const refresh = (entry: Entry) => {
  if (!entry.provider.hasUnsyncedChanges && entry.connected) entry.edited = false
  setHeld(
    entry.docId,
    waiting(entry) && !(isOnline() && entry.connected && entry.provider.isSynced),
  )
  // Not from inside the provider's own event: let it finish before it is torn down. An editor
  // may take the doc again before then (React re-runs effects in development).
  if (entry.editors.size === 0 && !waiting(entry)) {
    queueMicrotask(() => {
      if (entry.editors.size === 0 && !waiting(entry)) drop(entry)
    })
  }
}

/** Tells the person which doc's edits the server will not take. */
const sayNotSaved = (entry: Entry, noAccess: boolean) => {
  const title = entry.title
  toast.error(
    noAccess
      ? t`Your edits to “${title}” could not be saved: you can no longer open this document.`
      : t`Your edits to “${title}” could not be saved.`,
  )
}

const create = (docId: string, connect: Connect): Entry => {
  const ydoc = new Y.Doc()
  const provider = connect(docId, ydoc)
  const entry: Entry = {
    docId,
    ydoc,
    provider,
    editors: new Set(),
    title: "",
    connected: provider.configuration.websocketProvider.status === WebSocketStatus.Connected,
    edited: false,
    refused: false,
  }
  ydoc.on("update", (_update: Uint8Array, origin: unknown) => {
    // A read-only connection never sends what the editor writes (block ids): nothing waits.
    if (origin === provider || provider.authorizedScope === "readonly") return
    entry.edited = true
    refresh(entry)
  })
  provider.on("status", ({ status }: { status: WebSocketStatus }) => {
    entry.connected = status === WebSocketStatus.Connected
    refresh(entry)
  })
  provider.on("synced", () => refresh(entry))
  provider.on("unsyncedChanges", () => refresh(entry))
  provider.on("authenticationFailed", () => {
    if (entry.editors.size === 0) {
      sayNotSaved(entry, true)
      drop(entry)
      return
    }
    // Shown, the editor says the doc cannot be opened; edits it still held are named too, and
    // nothing keeps the doc once the editor goes.
    if (waiting(entry)) sayNotSaved(entry, true)
    entry.refused = true
    provider.disconnect()
    refresh(entry)
    for (const editor of entry.editors) editor.onFailed()
  })
  provider.on("close", ({ event }: { event: CloseEvent }) => {
    if (event.code !== CHANGES_NOT_SAVED) return
    // The server refused this person's edits, so reconnecting would only replay them.
    entry.refused = true
    provider.disconnect()
    if (entry.editors.size === 0) {
      sayNotSaved(entry, false)
      drop(entry)
    } else for (const editor of entry.editors) editor.onUnsaved()
    refresh(entry)
  })
  entries.set(docId, entry)
  stopWatchingConnection ??= subscribeOnline(() => {
    for (const each of entries.values()) refresh(each)
  })
  return entry
}

/**
 * The live copy of `docId` for an editor about to show it: the one this tab kept with waiting
 * edits, the one another pane shows, or a new connection. Pair with `closeLiveDoc`.
 */
export const openLiveDoc = (
  docId: string,
  handlers: LiveDocHandlers,
  connect: Connect = connectToServer,
): LiveDoc => {
  const entry = entries.get(docId) ?? create(docId, connect)
  entry.editors.add(handlers)
  if (entry.refused) handlers.onUnsaved()
  return entry
}

/**
 * The editor stopped showing the doc. Its connection goes with it unless edits still wait for the
 * server, then it stays, without this person's presence, until they are confirmed.
 */
export const closeLiveDoc = (doc: LiveDoc, handlers: LiveDocHandlers): void => {
  const entry = entries.get(doc.docId)
  if (entry === undefined || entry !== doc) return
  entry.editors.delete(handlers)
  if (entry.editors.size > 0) return
  entry.provider.awareness?.setLocalState({})
  refresh(entry)
}

/** Names the doc in the message shown if its kept edits cannot be saved. */
export const setLiveDocTitle = (docId: string, title: string): void => {
  const entry = entries.get(docId)
  if (entry !== undefined) entry.title = title
}

/** How many docs have edits only this tab holds. */
export const unsyncedDocCount = (): number => held.size

/** The docs with edits only this tab holds, as one value that changes only when they do. */
export const unsyncedSnapshot = (): string => [...held].join(" ")

/** Titles of the docs other than `docId` with edits only this tab holds, for the status bar. */
export const otherUnsyncedTitles = (docId: string | null): ReadonlyArray<string> =>
  [...held].flatMap((id) => (id === docId ? [] : [entries.get(id)?.title ?? ""]))

/** Re-runs `listener` whenever the docs with edits only this tab holds change. */
export const subscribeUnsynced = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * Lets the tab go without asking: the person chose to discard those edits (signing out). Kept docs
 * are dropped without sending anything more.
 */
export const discardUnsynced = (): void => {
  // Deleting the entry being visited is safe while iterating a Map.
  for (const entry of entries.values()) {
    entry.edited = false
    if (entry.editors.size === 0) drop(entry)
  }
  held.clear()
  window.removeEventListener("beforeunload", warn)
  emit()
}
