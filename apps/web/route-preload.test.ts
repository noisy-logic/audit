import { describe, expect, test } from "bun:test"
import { preload, preloadTable, routeSegments, type PreloadTable } from "./route-preload.ts"

const chunk = (
  fileName: string,
  moduleIds: string[],
  imports: string[] = [],
  options: { isEntry?: boolean; facadeModuleId?: string } = {},
) => ({
  type: "chunk" as const,
  fileName,
  moduleIds,
  imports,
  isEntry: options.isEntry ?? false,
  facadeModuleId: options.facadeModuleId ?? moduleIds[0] ?? null,
})
const split = (route: string) => `/repo/apps/web/src/routes/${route}.tsx?tsr-split=component`

const bundle = Object.fromEntries(
  [
    chunk("assets/index.js", ["/repo/apps/web/index.html"], ["assets/runtime.js"], {
      isEntry: true,
    }),
    chunk("assets/runtime.js", ["\0runtime"]),
    chunk(
      "assets/app.js",
      [split("_app"), "/repo/apps/web/src/components/app-shell.tsx"],
      ["assets/index.js", "assets/kit.js"],
    ),
    chunk("assets/kit.js", ["/repo/packages/kit/src/menu.tsx"], ["assets/index.js"]),
    chunk("assets/home.js", [split("_app.index")], ["assets/app.js"]),
    chunk("assets/board.js", [split("_app.p.$slug.board")], ["assets/kit.js", "assets/dnd.js"]),
    chunk("assets/dnd.js", ["/repo/node_modules/dnd/index.js"]),
    chunk("assets/project.js", [split("_app.p.$slug")], ["assets/app.js"]),
    chunk("assets/component.js", [split("_app.x.$componentId.$")], ["assets/app.js"]),
    chunk("assets/fallback.js", [split("_app.$")], ["assets/app.js"]),
    chunk("assets/login.js", [split("login")], ["assets/index.js"]),
    chunk("assets/locale-es.js", ["/repo/packages/i18n/src/locales/es/messages.ts"]),
    chunk("assets/editor.js", ["/repo/apps/web/src/editor/collab.ts"], ["assets/pm.js"]),
    chunk("assets/pm.js", ["/repo/node_modules/prosemirror-view/dist/index.js"]),
    { type: "asset", fileName: "assets/index.css" },
  ].map((file) => [file.fileName, file]),
)

const files = (table: PreloadTable, pathname: string, locale = "en") => {
  const added: string[] = []
  preload(
    table,
    pathname,
    "",
    locale,
    null,
    (file) => added.push(file),
    () => undefined,
  )
  return added.toSorted()
}

const reads = (table: PreloadTable, address: string, me: string | null = "ana") => {
  const url = new URL(address, "https://audit.test")
  const requested: string[] = []
  preload(
    table,
    url.pathname,
    url.search,
    "en",
    me,
    () => undefined,
    (request) => requested.push(request),
  )
  return requested
}

describe("route preloading", () => {
  const table = preloadTable(bundle, undefined, {}, {})

  test("segments drop layouts and index routes", () => {
    expect(routeSegments("_app._chat.c.$channelId")).toEqual(["c", "$channelId"])
    expect(routeSegments("_app.p.$slug.docs.index")).toEqual(["p", "$slug", "docs"])
  })

  test("a page gets its files and its layouts', never what the entry loads", () => {
    expect(files(table, "/p/engineering/board")).toEqual([
      "/assets/app.js",
      "/assets/board.js",
      "/assets/dnd.js",
      "/assets/kit.js",
      "/assets/project.js",
    ])
    expect(files(table, "/")).toEqual(["/assets/app.js", "/assets/home.js", "/assets/kit.js"])
    expect(files(table, "/login")).toEqual(["/assets/login.js"])
  })

  test("fixed segments beat parameters, and a catch-all comes last", () => {
    expect(files(table, "/x/mail/inbox/1")).toContain("/assets/component.js")
    expect(files(table, "/x/mail/inbox/1")).not.toContain("/assets/fallback.js")
    expect(files(table, "/nowhere/at/all")).toContain("/assets/fallback.js")
    expect(files(table, "/p/engineering")).toContain("/assets/project.js")
  })

  test("the reader's catalog comes with it", () => {
    expect(files(table, "/login", "es")).toEqual(["/assets/locale-es.js", "/assets/login.js"])
  })

  test("a page's on-demand modules come with it, with their imports", () => {
    const withEditor = preloadTable(
      bundle,
      undefined,
      {
        "_app.p.$slug.board": ["src/editor/collab.ts"],
      },
      {},
    )
    expect(files(withEditor, "/p/engineering/board")).toContain("/assets/editor.js")
    expect(files(withEditor, "/p/engineering/board")).toContain("/assets/pm.js")
    expect(files(withEditor, "/")).not.toContain("/assets/editor.js")
    expect(() => preloadTable(bundle, undefined, { _app: ["src/gone.ts"] }, {})).toThrow()
  })

  test("what a page needs only once it is drawn comes after the rest", () => {
    const withLater = preloadTable(
      bundle,
      undefined,
      {},
      { "_app.p.$slug.board": ["src/editor/collab.ts"] },
    )
    const added: Array<readonly [string, boolean]> = []
    preload(
      withLater,
      "/p/engineering/board",
      "",
      "en",
      null,
      (file, later) => added.push([file, later]),
      () => {},
    )
    const late = added.filter(([, later]) => later).map(([file]) => file)
    expect(late).toEqual(["/assets/editor.js", "/assets/pm.js"])
    expect(added.map(([file]) => file)).toContain("/assets/project.js")
  })
})

describe("API reads", () => {
  const table = preloadTable(
    bundle,
    {
      _app: { urls: ["/api/me", "/api/members"] },
      "_app.p.$slug.board": {
        urls: ["/api/projects/at/$slug/board", "/api/members"],
        search: ["task"],
        unless: { "/api/projects/at/$slug/board": ["layout.$me", "table"] },
      },
      "_app.index": { urls: ["/api/me/tasks/list?assigneeId=$me"] },
    },
    {},
    {},
  )

  test("a read is left to the page when the person's stored choice makes the page ask another", () => {
    const stored = new Map<string, string>()
    const storage = { getItem: (key: string) => stored.get(key) ?? null }
    const saved = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
    Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true })
    try {
      expect(reads(table, "/p/engineering/board", "ana")).toContain(
        "/api/projects/at/engineering/board",
      )
      stored.set("layout.bea", "table")
      expect(reads(table, "/p/engineering/board", "ana")).toContain(
        "/api/projects/at/engineering/board",
      )
      stored.set("layout.ana", "table")
      expect(reads(table, "/p/engineering/board", "ana")).toEqual(["/api/me", "/api/members"])
    } finally {
      if (saved === undefined) Reflect.deleteProperty(globalThis, "localStorage")
      else Object.defineProperty(globalThis, "localStorage", saved)
    }
  })

  test("$me is the person remembered signed in", () => {
    expect(reads(table, "/", "0190a3c4-0000-7000-8000-0000000000aa")).toEqual([
      "/api/me",
      "/api/members",
      "/api/me/tasks/list?assigneeId=0190a3c4-0000-7000-8000-0000000000aa",
    ])
  })

  test("a page starts its layouts' reads and its own, each once, with the address's parameters", () => {
    expect(reads(table, "/p/engineering/board")).toEqual([
      "/api/me",
      "/api/members",
      "/api/projects/at/engineering/board",
    ])
    expect(reads(table, "/p/engineering/board?task=4")).toContain(
      "/api/projects/at/engineering/board",
    )
  })

  test("a search parameter the reads do not allow leaves the page's own reads to the page", () => {
    expect(reads(table, "/p/engineering/board?assigneeId=1&task=4")).toEqual([
      "/api/me",
      "/api/members",
    ])
  })

  test("nothing is asked for while nobody is remembered signed in, nor on a page without reads", () => {
    expect(reads(table, "/p/engineering/board", null)).toEqual([])
    expect(reads(table, "/login")).toEqual([])
  })
})
