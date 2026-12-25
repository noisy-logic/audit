import "../../../test/dom.ts"
import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { WebSocketStatus, type HocuspocusProvider } from "@hocuspocus/provider"
import { toast } from "sonner"
import type * as Y from "yjs"
import { CHANGES_NOT_SAVED } from "@audit/contracts/collab"
import type { LiveDocHandlers } from "./live-docs.ts"
import { discardUnsynced, otherUnsyncedTitles, unsyncedDocCount } from "./unsynced-docs.ts"
// Loaded after dom.ts registers the Lingui macro mock; static imports evaluate too early.
const { closeLiveDoc, openLiveDoc, setLiveDocTitle } = await import("./live-docs.ts")

/** Stands in for the Hocuspocus connection: the test plays the server. */
class FakeProvider {
  readonly listeners = new Map<string, Set<(payload: never) => void>>()
  unsyncedChanges = 0
  isSynced = false
  destroyed = false
  authorizedScope: "read-write" | "readonly" | undefined = undefined
  awareness = { setLocalState: () => {} }
  configuration = { websocketProvider: { status: WebSocketStatus.Disconnected } }
  constructor(readonly ydoc: Y.Doc) {
    // Like the real provider: a local edit waits for the server's confirmation.
    ydoc.on("update", (_update: Uint8Array, origin: unknown) => {
      if (origin === this) return
      this.unsyncedChanges += 1
      this.emit("unsyncedChanges", {})
    })
  }
  get hasUnsyncedChanges() {
    return this.unsyncedChanges > 0
  }
  on(name: string, listener: (payload: never) => void) {
    const set = this.listeners.get(name) ?? new Set()
    set.add(listener)
    this.listeners.set(name, set)
  }
  emit(name: string, payload: unknown) {
    for (const listener of this.listeners.get(name) ?? [])
      (listener as (p: unknown) => void)(payload)
  }
  connect() {
    this.configuration.websocketProvider.status = WebSocketStatus.Connected
    this.isSynced = true
    this.emit("status", { status: WebSocketStatus.Connected })
  }
  confirm() {
    this.unsyncedChanges = 0
    this.emit("unsyncedChanges", {})
  }
  disconnect() {}
  destroy() {
    this.destroyed = true
  }
}

let created: FakeProvider[] = []
const connect = (_docId: string, ydoc: Y.Doc) => {
  const provider = new FakeProvider(ydoc)
  created.push(provider)
  return provider as unknown as HocuspocusProvider
}
const editor = (): LiveDocHandlers => ({ onFailed: () => {}, onUnsaved: () => {} })
const type = (ydoc: Y.Doc, text: string) => ydoc.getText("t").insert(0, text)
/** Lets a pending drop (queued as a microtask before this one) run. */
const settle = () => Promise.resolve()

/** Whether leaving the page now would ask first. */
const asks = () => {
  const event = new Event("beforeunload", { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}

afterEach(async () => {
  discardUnsynced()
  for (const provider of created) provider.confirm()
  await settle()
  created = []
})

describe("edits made offline outlive the editor", () => {
  test("leaving the doc keeps them, opening it again shows them, and they go once confirmed", async () => {
    const first = editor()
    const doc = openLiveDoc("a", first, connect)
    type(doc.ydoc, "offline words")
    expect(unsyncedDocCount()).toBe(1)
    closeLiveDoc(doc, first)
    await settle()
    expect(created[0]?.destroyed).toBe(false)
    expect(unsyncedDocCount()).toBe(1)
    expect(asks()).toBe(true)

    const again = editor()
    const reopened = openLiveDoc("a", again, connect)
    expect(reopened.ydoc.getText("t").toString()).toBe("offline words")
    expect(created).toHaveLength(1)
    closeLiveDoc(reopened, again)

    created[0]?.connect()
    created[0]?.confirm()
    await settle()
    expect(created[0]?.destroyed).toBe(true)
    expect(unsyncedDocCount()).toBe(0)
    expect(asks()).toBe(false)
  })

  test("an edit typed just before leaving while online is sent before the connection goes", async () => {
    const handlers = editor()
    const doc = openLiveDoc("b", handlers, connect)
    created[0]?.connect()
    type(doc.ydoc, "last words")
    closeLiveDoc(doc, handlers)
    await settle()
    expect(created[0]?.destroyed).toBe(false)
    // On its way: leaving the page does not ask.
    expect(asks()).toBe(false)
    created[0]?.confirm()
    await settle()
    expect(created[0]?.destroyed).toBe(true)
  })

  test("a doc left without edits closes its connection at once", async () => {
    const handlers = editor()
    const doc = openLiveDoc("c", handlers, connect)
    closeLiveDoc(doc, handlers)
    await settle()
    expect(created[0]?.destroyed).toBe(true)
  })

  test("the status bar names the other docs waiting", () => {
    const one = editor()
    const docA = openLiveDoc("a", one, connect)
    setLiveDocTitle("a", "Plan")
    type(docA.ydoc, "x")
    closeLiveDoc(docA, one)
    expect(otherUnsyncedTitles("b")).toEqual(["Plan"])
    expect(otherUnsyncedTitles("a")).toEqual([])
  })

  test("losing access names the doc whose kept edits could not be saved", async () => {
    const error = spyOn(toast, "error")
    try {
      const handlers = editor()
      const doc = openLiveDoc("d", handlers, connect)
      setLiveDocTitle("d", "Budget")
      type(doc.ydoc, "x")
      closeLiveDoc(doc, handlers)
      created[0]?.emit("authenticationFailed", { reason: "permission-denied" })
      expect(error.mock.calls[0]?.[0]).toContain("Budget")
      expect(created[0]?.destroyed).toBe(true)
      expect(unsyncedDocCount()).toBe(0)

      const other = editor()
      const refused = openLiveDoc("e", other, connect)
      setLiveDocTitle("e", "Notes")
      type(refused.ydoc, "x")
      closeLiveDoc(refused, other)
      created[1]?.emit("close", { event: { code: CHANGES_NOT_SAVED } })
      expect(error.mock.calls[1]?.[0]).toContain("Notes")
      expect(created[1]?.destroyed).toBe(true)
    } finally {
      error.mockRestore()
    }
  })

  test("signing out discards the kept docs without asking again", async () => {
    const handlers = editor()
    const doc = openLiveDoc("f", handlers, connect)
    type(doc.ydoc, "x")
    closeLiveDoc(doc, handlers)
    discardUnsynced()
    expect(unsyncedDocCount()).toBe(0)
    expect(asks()).toBe(false)
    expect(created[0]?.destroyed).toBe(true)
  })
})

describe("what the tab keeps", () => {
  test("fifty docs opened and left online keep nothing alive", async () => {
    for (let index = 0; index < 50; index += 1) {
      const handlers = editor()
      const doc = openLiveDoc(`doc-${index}`, handlers, connect)
      created.at(-1)?.connect()
      // Opening writes block ids; the server confirms them.
      type(doc.ydoc, "id")
      created.at(-1)?.confirm()
      closeLiveDoc(doc, handlers)
    }
    await settle()
    expect(created.filter((provider) => !provider.destroyed)).toEqual([])
    expect(unsyncedDocCount()).toBe(0)
  })

  test("a read-only reader's editor writes are never waited for", async () => {
    const handlers = editor()
    const doc = openLiveDoc("read-only", handlers, connect)
    const provider = created[0]
    if (provider === undefined) throw new Error("no provider")
    provider.authorizedScope = "readonly"
    type(doc.ydoc, "id")
    closeLiveDoc(doc, handlers)
    await settle()
    expect(provider.destroyed).toBe(true)
  })

  test("access lost while the doc is shown names its unsaved edits and keeps nothing after", async () => {
    const error = spyOn(toast, "error")
    try {
      let failed = false
      const handlers = { onFailed: () => (failed = true), onUnsaved: () => {} }
      const doc = openLiveDoc("revoked", handlers, connect)
      setLiveDocTitle("revoked", "Salaries")
      type(doc.ydoc, "x")
      created[0]?.emit("authenticationFailed", { reason: "permission-denied" })
      expect(failed).toBe(true)
      expect(error.mock.calls[0]?.[0]).toContain("Salaries")
      expect(unsyncedDocCount()).toBe(0)
      closeLiveDoc(doc, handlers)
      await settle()
      expect(created[0]?.destroyed).toBe(true)
    } finally {
      error.mockRestore()
    }
  })
})
