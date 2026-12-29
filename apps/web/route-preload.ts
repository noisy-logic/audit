/**
 * Starts the current route's files, the reader's catalog and the route's first API reads
 * downloading with the page. Without it they wait for the app shell to download and run, then for
 * the session check, before the router asks for them. The build writes a small classic script
 * (`assets/route-preload-*.js`) that `index.html` runs first: it matches the address against the
 * routes, adds a `modulepreload` link for each file the route needs that the page does not already
 * load, and starts the route's reads (`ROUTE_REQUESTS` in web-core's `preload.ts`) when this
 * browser remembers someone signed in.
 */
import { LAST_PERSON_KEY } from "@audit/web-core/person-storage"
import { ROUTE_REQUESTS } from "@audit/web-core/preload"
import { COLLAPSED_KEY, SIDEBAR_WIDTH, WIDTH_KEY } from "@audit/web-core/sidebar"
import { PENDING_SIGN_OUT_KEY } from "@audit/web-core/sign-out"
import type { Plugin } from "vite"

/**
 * One API read: its URL (`$param` from the address) and the search parameters the address may
 * carry for it to be the page's read, `null` for any.
 */
export type PreloadRequest = readonly [
  url: string,
  search: ReadonlyArray<string> | null,
  /** 1: started only for someone this browser does not remember signed in (the sign-in page). */
  signedOut?: 0 | 1,
  /** Not started when this browser keeps this value under this key (`$me` the person's id). */
  unless?: readonly [key: string, value: string],
]

/**
 * One route file: its URL segments (`$param`, `$` for the rest), and its files and reads as
 * indexes into the table's `files` and `requests`.
 */
export type PreloadRoute = readonly [
  segments: ReadonlyArray<string>,
  files: ReadonlyArray<number>,
  requests: ReadonlyArray<number>,
]

/**
 * Each file and read is written once and routes point at it: a route repeats its layouts' files,
 * and the table, run before the page's first paint, was mostly those repeats.
 */
export interface PreloadTable {
  readonly files: ReadonlyArray<string>
  /** The files (as indexes) fetched after the others: the page is read before they are needed. */
  readonly later: ReadonlyArray<number>
  readonly requests: ReadonlyArray<PreloadRequest>
  readonly routes: ReadonlyArray<PreloadRoute>
  /** Catalog file by locale. */
  readonly catalogs: Readonly<Record<string, string>>
}

/**
 * The URL segments of a route file (`_app.p.$slug.board` → `p`, `$slug`, `board`): `_`-prefixed
 * names are layouts without a segment, `index` is the parent's own address.
 */
export const routeSegments = (file: string): ReadonlyArray<string> =>
  file.split(".").filter((part) => !part.startsWith("_") && part !== "index")

/**
 * Runs in the page, as the script's body: written without anything from outside, since it is
 * serialized. Picks the most specific route for `pathname` (a fixed segment beats a parameter, a
 * parameter beats the end of a route, which beats a catch-all), adds its files (the table lists
 * them with its layouts'), and the catalog for `locale`. When someone is remembered signed in
 * (`me`, their id), it also starts the route's reads whose search parameters allow those of
 * `search`; `$me` in a read's URL is that id.
 */
export const preload = (
  table: PreloadTable,
  pathname: string,
  search: string,
  locale: string,
  me: string | null,
  add: (file: string, later: boolean) => void,
  request: (url: string) => void,
): void => {
  const parts = pathname.split("/").filter((part) => part !== "")
  let best: PreloadRoute | undefined
  let bestScore = ""
  for (const route of table.routes) {
    const segments = route[0]
    let score = ""
    let matched = segments.length === parts.length
    for (let index = 0; index < segments.length; index++) {
      const segment = segments[index] ?? ""
      if (segment === "$") {
        score += "1"
        matched = true
        break
      }
      if (index >= parts.length) {
        matched = false
        break
      }
      if (segment.startsWith("$")) score += "3"
      else if (segment === parts[index]) score += "4"
      else {
        matched = false
        break
      }
    }
    // Segment by segment; at a tie the later (deeper) file wins.
    if (matched && (best === undefined || score.padEnd(32, "2") >= bestScore.padEnd(32, "2"))) {
      best = route
      bestScore = score
    }
  }
  const seen: Record<string, true> = {}
  const addOnce = (file: string, later: boolean) => {
    if (seen[file] === true) return
    seen[file] = true
    add(file, later)
  }
  if (best !== undefined)
    for (const file of best[1]) addOnce(table.files[file] ?? "", table.later.indexOf(file) >= 0)
  const catalog = table.catalogs[locale]
  if (catalog !== undefined) addOnce(catalog, false)
  if (best === undefined) return
  const params: Record<string, string> = { me: me ?? "" }
  for (let index = 0; index < best[0].length; index++) {
    const segment = best[0][index] ?? ""
    if (segment.startsWith("$") && segment !== "$") params[segment.slice(1)] = parts[index] ?? ""
  }
  const keys: Array<string> = []
  new URLSearchParams(search).forEach((_value, key) => {
    keys.push(key)
  })
  const requested: Record<string, true> = {}
  for (const index of best[2]) {
    const [url, allowed, signedOut, unless] = table.requests[index] ?? ["", null]
    if ((me === null) !== (signedOut === 1)) continue
    if (unless !== undefined) {
      let stored: string | null = null
      try {
        stored = localStorage.getItem(unless[0].replace("$me", me ?? ""))
      } catch {}
      if (stored === unless[1]) continue
    }
    if (allowed !== null && keys.some((key) => allowed.indexOf(key) < 0)) continue
    const filled = url.replace(/\$(\w+)/g, (_match, name: string) =>
      encodeURIComponent(params[name] ?? ""),
    )
    if (requested[filled] === true) continue
    requested[filled] = true
    request(filled)
  }
}

/** The reader's locale as the app picks it first: the remembered one, else the browser's. */
const SCRIPT_LOCALE = `(function () {
  var stored = null
  try { stored = localStorage.getItem("audit.locale") } catch (e) {}
  if (stored === "en" || stored === "es" || stored === "pt-BR") return stored
  var languages = navigator.languages || []
  for (var i = 0; i < languages.length; i++) {
    var tag = String(languages[i]).toLowerCase()
    if (tag === "pt" || tag.indexOf("pt-") === 0) return "pt-BR"
    if (tag === "es" || tag.indexOf("es-") === 0) return "es"
    if (tag === "en" || tag.indexOf("en-") === 0) return "en"
  }
  return "en"
})()`

/**
 * The id of the person this browser remembers signed in (`sessionQuery` keeps them) with no
 * sign-out waiting for the server, else null: only then are the reads worth starting, the session
 * among them.
 */
const SCRIPT_ME = `(function () {
  try {
    if (localStorage.getItem(${JSON.stringify(PENDING_SIGN_OUT_KEY)}) !== null) return null
    var me = JSON.parse(localStorage.getItem(${JSON.stringify(LAST_PERSON_KEY)}) || "null")
    return me !== null && typeof me.userId === "string" ? me.userId : null
  } catch (e) {
    return null
  }
})()`

/**
 * Shows the frame's outline in `index.html` at the sidebar's width on this device (`sidebar.ts`;
 * the kit's rail is 57 px wide). Only an app page that starts its reads for someone signed in shows
 * it; to anyone else every page shows the sign-in page's outline, where the app sends them.
 */
const SCRIPT_SHOW_SHELL = `function () {
  var root = document.documentElement
  if (root.hasAttribute("data-boot-shell")) return
  root.setAttribute("data-boot-shell", "")
  try {
    var rail = localStorage.getItem(${JSON.stringify(COLLAPSED_KEY)}) === "true"
    var width = Number(localStorage.getItem(${JSON.stringify(WIDTH_KEY)}))
    if (rail) root.setAttribute("data-boot-rail", "")
    root.style.setProperty("--boot-sidebar", (rail ? 57 : width > 0
      ? Math.min(${SIDEBAR_WIDTH.max}, Math.max(${SIDEBAR_WIDTH.min}, width))
      : ${SIDEBAR_WIDTH.default}) + "px")
  } catch (e) {}
}`

/**
 * The script `index.html` runs before the app. Each read's response waits on
 * `window.auditPreloaded` for the app's first request of the same URL (web-core's `preload.ts`).
 */
export const preloadScript = (table: PreloadTable): string =>
  `(function () {
var showShell = ${SCRIPT_SHOW_SHELL};
var me = ${SCRIPT_ME};
if (me === null) document.documentElement.setAttribute("data-boot-auth", "");
(${preload.toString()})(${JSON.stringify(table)}, location.pathname, location.search, ${SCRIPT_LOCALE}, me, function (file, later) {
  var link = document.createElement("link")
  link.rel = "modulepreload"
  if (later) link.fetchPriority = "low"
  link.crossOrigin = ""
  link.href = file
  document.head.appendChild(link)
}, function (url) {
  if (me !== null) showShell()
  var waiting = window.auditPreloaded || (window.auditPreloaded = {})
  var response = fetch(url, { credentials: "same-origin" })
  // A failure is the app's to see when it takes the response, not an unhandled rejection.
  response.catch(function () {})
  waiting[url] = response
})
})()\n`

interface Chunk {
  readonly type: "chunk"
  readonly fileName: string
  readonly isEntry: boolean
  readonly imports: ReadonlyArray<string>
  readonly moduleIds: ReadonlyArray<string>
  readonly facadeModuleId: string | null
}

const ROUTE_COMPONENT = /[\\/]src[\\/]routes[\\/]([^\\/?]+)\.tsx\?tsr-split=component$/
const CATALOG = /[\\/]locales[\\/]([^\\/]+)[\\/]messages\.ts$/

/**
 * Modules a route's page imports on demand but always draws with (by source path under
 * `apps/web/`): they download with the page instead of after its code has run. The docs workspace
 * comes through `lazy-workspace.ts`.
 */
export const ROUTE_MODULES: Readonly<Record<string, ReadonlyArray<string>>> = {
  "_app.docs": ["src/docs/workspace.tsx"],
  "_app.p.$slug.docs": ["src/docs/workspace.tsx"],
}

/**
 * The same for what a page needs only after it has been drawn, fetched at a low priority so that
 * it does not hold up the rest: a doc shows its saved text first, and its editor once idle.
 */
export const ROUTE_LATER: Readonly<Record<string, ReadonlyArray<string>>> = {
  "_app.docs.$docId": ["src/editor/collab.ts"],
  "_app.p.$slug.docs.$docId": ["src/editor/collab.ts"],
}

/**
 * The table for a built bundle. A route's files are the chunk holding its component and that
 * chunk's static imports, and those of its `ROUTE_MODULES` and `ROUTE_LATER`, with its layouts' files, less what the
 * entry loads anyway. Layouts come first in the table, so a page's own route wins a tie.
 */
export const preloadTable = (
  bundle: Readonly<Record<string, { readonly type: string }>>,
  requests: typeof ROUTE_REQUESTS = ROUTE_REQUESTS,
  modules: typeof ROUTE_MODULES = ROUTE_MODULES,
  laterModules: typeof ROUTE_LATER = ROUTE_LATER,
): PreloadTable => {
  const chunks = Object.values(bundle).filter((file): file is Chunk => file.type === "chunk")
  const byName = new Map(chunks.map((chunk) => [chunk.fileName, chunk]))
  const closure = (start: string, into: Set<string>) => {
    if (into.has(start)) return into
    into.add(start)
    for (const name of byName.get(start)?.imports ?? []) closure(name, into)
    return into
  }
  const entry = new Set<string>()
  for (const chunk of chunks) if (chunk.isEntry) closure(chunk.fileName, entry)
  const ownFiles = new Map<string, ReadonlyArray<string>>()
  const catalogs: Record<string, string> = {}
  for (const chunk of chunks) {
    for (const id of chunk.moduleIds) {
      const route = ROUTE_COMPONENT.exec(id)?.[1]
      if (route !== undefined) {
        const files = [...closure(chunk.fileName, new Set())].filter((file) => !entry.has(file))
        ownFiles.set(route, files)
      }
    }
    const locale =
      chunk.facadeModuleId === null ? undefined : CATALOG.exec(chunk.facadeModuleId)?.[1]
    if (locale !== undefined) catalogs[locale] = `/${chunk.fileName}`
  }
  const withModules = (table: typeof ROUTE_MODULES) => {
    const added = new Set<string>()
    for (const [route, sources] of Object.entries(table)) {
      const files = new Set(ownFiles.get(route))
      for (const source of sources) {
        const holder = chunks.find((chunk) =>
          chunk.moduleIds.some((id) => id.endsWith(`/apps/web/${source}`)),
        )
        if (holder === undefined) throw new Error(`route-preload: no chunk holds ${source}`)
        for (const file of closure(holder.fileName, new Set())) {
          if (entry.has(file)) continue
          files.add(file)
          added.add(file)
        }
      }
      ownFiles.set(route, [...files])
    }
    return added
  }
  withModules(modules)
  // What a page draws with comes first, also when the later part needs it too.
  const first = new Set([...ownFiles.values()].flat())
  const later = [...withModules(laterModules)].filter((file) => !first.has(file))
  const names = [...ownFiles.keys()].toSorted((a, b) => a.split(".").length - b.split(".").length)
  const fileIndex = new Map<string, number>()
  const readIndex = new Map<string, number>()
  const reads: Array<PreloadRequest> = []
  const routes = names.map((name): PreloadRoute => {
    const files = new Set<number>()
    const own: Array<number> = []
    for (const layout of names) {
      if (layout === name || name.startsWith(`${layout}.`)) {
        for (const file of ownFiles.get(layout) ?? []) {
          const path = `/${file}`
          if (!fileIndex.has(path)) fileIndex.set(path, fileIndex.size)
          files.add(fileIndex.get(path) ?? 0)
        }
        const layoutReads = requests[layout]
        for (const url of layoutReads?.urls ?? []) {
          const unless = layoutReads?.unless?.[url]
          const signedOut = layoutReads?.signedOut === true ? 1 : 0
          const read: PreloadRequest =
            unless !== undefined
              ? [url, layoutReads?.search ?? null, signedOut, unless]
              : signedOut === 1
                ? [url, layoutReads?.search ?? null, 1]
                : [url, layoutReads?.search ?? null]
          const key = JSON.stringify(read)
          if (!readIndex.has(key)) {
            readIndex.set(key, reads.length)
            reads.push(read)
          }
          own.push(readIndex.get(key) ?? 0)
        }
      }
    }
    return [routeSegments(name), [...files], own]
  })
  return {
    files: [...fileIndex.keys()],
    later: later.map((file) => fileIndex.get(`/${file}`) ?? -1),
    requests: reads,
    routes,
    catalogs,
  }
}

/** Writes the script and puts it first in `index.html`. */
export const routePreload = (): Plugin => ({
  name: "audit:route-preload",
  apply: "build",
  generateBundle: {
    order: "post",
    handler(_options, bundle) {
      const html = bundle["index.html"]
      if (html === undefined || html.type !== "asset") return
      const reference = this.emitFile({
        type: "asset",
        name: "route-preload.js",
        source: preloadScript(preloadTable(bundle)),
      })
      const src = `/${this.getFileName(reference)}`
      html.source = String(html.source).replace(
        /<script type="module"/,
        `<script src="${src}"></script>\n    <script type="module"`,
      )
    },
  },
})
