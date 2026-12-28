import { createTestContext } from "@audit/component-sdk/testing/web"
import "../../test/dom.ts"
import { afterEach, describe, expect, test } from "bun:test"
import { type ComponentWeb, lazy, writable } from "@audit/component-sdk/web"
import type { EnabledComponent } from "@audit/domain/components/schema"
import { QueryClient } from "@tanstack/query-core"
import { apiRequests, serveApi } from "../../test/api.ts"
import { discardHeld } from "../preload.ts"
import { sendRequest } from "../writes.ts"
import { createWebContext } from "./context.ts"
import { webMismatch } from "./host.ts"
import { manifestReads, moduleReads, readPageAhead } from "./page-reads.ts"

const notes: EnabledComponent = {
  id: "notes" as EnabledComponent["id"],
  version: "1.0.0",
  name: "Notes",
  contributes: {
    pages: [
      { path: "/", title: { en: "Notes" }, reads: ["/notes"] },
      { path: "/note/:id", title: { en: "Note" }, reads: ["/notes/:id?full=1"] },
    ],
  },
  permissionsPolicy: [],
  web: `/components/notes/${"a".repeat(64)}/web.js`,
  style: null,
  availability: null,
}

const context = () =>
  createWebContext(notes, writable<unknown>(null), {
    queryClient: new QueryClient(),
    locale: () => "en",
    timeZone: () => "UTC",
    user: () => ({ id: "u1", name: "Mia", role: "member" }),
    navigate: () => {},
    confirm: async () => true,
    pickItem: async () => null,
    overlay: async () => {},
    richText: createTestContext().context.richText,
  })

/** Answers every GET of the notes' API with its own path, counting what reaches the server. */
const serveNotes = (answer: (path: string) => unknown = (path) => ({ path })) =>
  serveApi((request) =>
    request.method === "GET" ? Response.json(answer(request.url.pathname)) : new Response(null),
  )

afterEach(() => discardHeld())

describe("a component page's first reads", () => {
  test("the manifest's are filled with the page's parameters", () => {
    expect(manifestReads(notes.contributes.pages![1]!, { id: "a b" })).toEqual([
      "/notes/a%20b?full=1",
    ])
    expect(manifestReads({}, {})).toEqual([])
  })

  test("the page's own request takes what was read ahead, and nothing is asked twice", async () => {
    serveNotes()
    readPageAhead("notes", manifestReads(notes.contributes.pages![0]!, {}))
    const api = context().api
    expect(await api.json("GET", "/notes")).toEqual({ path: "/api/components/notes/notes" })
    // Taken once: the next read asks the server again.
    await api.json("GET", "/notes")
    expect(apiRequests.map((request) => request.url.pathname)).toEqual([
      "/api/components/notes/notes",
      "/api/components/notes/notes",
    ])
  })

  test("a write before the page asks drops what was read ahead: the page reads the change", async () => {
    // The read ahead (the first GET) gets the notes before the write, any later read after it.
    let reads = 0
    serveNotes(() => ({ version: ++reads === 1 ? 1 : 2 }))
    readPageAhead("notes", ["/notes"])
    await sendRequest(globalThis.fetch, "/api/components/notes/notes", { method: "POST" })
    expect(await context().api.json("GET", "/notes")).toEqual({ version: 2 })
  })

  test("the web module's are its own for the page's address; a failing one names none", () => {
    const web: ComponentWeb = {
      reads: {
        "/": (page) => [`/notes?tag=${page.search.get("tag")}`],
        "/note/:id": () => {
          throw new Error("no")
        },
      },
    }
    const address = { params: {}, search: new URLSearchParams("tag=x") }
    const { context: test } = createTestContext()
    expect(moduleReads(web, "/", address, test)).toEqual(["/notes?tag=x"])
    expect(moduleReads(web, "/note/:id", address, test)).toEqual([])
    expect(moduleReads({}, "/", address, test)).toEqual([])
  })

  test("a web module may not name reads of a page its manifest does not declare", () => {
    // Never loaded here: only which pages it has counts.
    const never = lazy(() => new Promise<never>(() => {}))
    const pages = { "/": never, "/note/:id": never }
    expect(webMismatch(notes.contributes, { pages, reads: { "/": () => [] } })).toBeNull()
    expect(webMismatch(notes.contributes, { pages, reads: { "/other": () => [] } })).toContain(
      "/other",
    )
  })
})
