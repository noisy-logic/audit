/**
 * `bun run check:bundle`: fails when the web app shell grows past its budget.
 *
 * The shell is everything `apps/web/dist/index.html` makes the browser fetch before the first
 * route renders: the HTML itself, its classic and module scripts, the module preloads Vite
 * injects for the entry's static imports, and the stylesheets. Route chunks and lazily imported
 * libraries (editor extras, math) are left out on purpose: they load on demand,
 * and this check exists so they stay that way. The translations are budgeted apart: each reader
 * downloads one catalog, their own language. Sizes are gzip level 9, the copy the server sends a
 * browser without brotli (the build writes both; brotli is smaller still).
 *
 * The shell alone would miss code that a page pulls in, so a few pages have a budget of their own:
 * all the scripts a browser runs before the page shows, the shell and the app's frame included.
 *
 * Files that import each other in a circle fail it too, whatever their size: one of them runs before
 * the other's constants are set, and reads `undefined` without a word (the marks on cards were gone
 * from a build whose types, tests and budgets were all good).
 *
 * Run `bun run build:web` first. `--json` prints the measurement for tooling.
 */
import { Glob } from "bun"
import { join } from "node:path"
import { gzipSync } from "node:zlib"

/** The budget for the shell without translations, in gzipped bytes. */
export const SHELL_BUDGET = 240 * 1024

/** The budget for each language's catalog, in gzipped bytes. */
export const CATALOG_BUDGET = 38 * 1024

/**
 * Pages with a budget for all their scripts, by the start of their chunk's file name; `framed`
 * pages load the app's frame as well. An editor in one of them shows at once: it is 95 KB and more.
 */
export const PAGE_BUDGETS: ReadonlyArray<{
  readonly page: string
  readonly chunk: string
  readonly framed: boolean
  readonly budget: number
}> = [
  { page: "Sign-in", chunk: "sign-in-", framed: false, budget: 246 * 1024 },
  { page: "Projects", chunk: "_app.projects.index-", framed: true, budget: 345 * 1024 },
  { page: "Board", chunk: "_app.p._slug.board-", framed: true, budget: 410 * 1024 },
]

/** The chunk of the app's frame: sidebar, top bar, palette. */
const FRAME_CHUNK = "_app-"

const ASSET_REFERENCE =
  /<(?:script[^>]*\ssrc|link[^>]*\srel="(?:modulepreload|stylesheet)"[^>]*\shref)="([^"]+)"/g

export interface ShellAsset {
  readonly path: string
  readonly gzipBytes: number
}

/** Local asset paths `index.html` loads up front, in document order and without duplicates. */
export const shellAssets = (html: string): ReadonlyArray<string> => {
  const seen = new Set<string>()
  for (const match of html.matchAll(ASSET_REFERENCE)) {
    const path = match[1] ?? ""
    if (path.startsWith("/") && !path.startsWith("//")) seen.add(path)
  }
  return [...seen]
}

const gzipSize = (bytes: Uint8Array) => gzipSync(bytes, { level: 9 }).byteLength

/** Measures the shell of a built `dist` directory. */
export const measureShell = async (dist: string): Promise<ReadonlyArray<ShellAsset>> => {
  const html = await Bun.file(join(dist, "index.html")).bytes()
  const assets: ShellAsset[] = [{ path: "/index.html", gzipBytes: gzipSize(html) }]
  for (const path of shellAssets(new TextDecoder().decode(html))) {
    const file = Bun.file(join(dist, path))
    if (!(await file.exists())) throw new Error(`index.html references a missing file: ${path}`)
    assets.push({ path, gzipBytes: gzipSize(await file.bytes()) })
  }
  return assets
}

const STATIC_IMPORT = /(?:\bfrom|\bimport)\s*["']\.\/([^"']+\.js)["']/g

/** The groups of script files that import each other in a circle, by name. */
export const circularChunks = async (
  dist: string,
): Promise<ReadonlyArray<ReadonlyArray<string>>> => {
  const imports = new Map<string, ReadonlyArray<string>>()
  for await (const name of new Glob("*.js").scan(join(dist, "assets"))) {
    const text = await Bun.file(join(dist, "assets", name)).text()
    imports.set(
      name,
      [...text.matchAll(STATIC_IMPORT)].map((match) => match[1]!),
    )
  }
  // Tarjan's strongly connected components.
  const order = new Map<string, number>()
  const open: Array<string> = []
  const circles: Array<ReadonlyArray<string>> = []
  const visit = (name: string): number => {
    order.set(name, order.size)
    let low = order.get(name)!
    open.push(name)
    for (const next of imports.get(name) ?? []) {
      if (!imports.has(next)) continue
      if (!order.has(next)) low = Math.min(low, visit(next))
      else if (open.includes(next)) low = Math.min(low, order.get(next)!)
    }
    if (low === order.get(name)) {
      const circle = open.splice(open.indexOf(name))
      if (circle.length > 1) circles.push(circle.toSorted())
    }
    return low
  }
  for (const name of imports.keys()) if (!order.has(name)) visit(name)
  return circles
}

export interface PageWeight {
  readonly page: string
  readonly budget: number
  /** How many script files the page needs, and their gzipped size; `null`: its chunk is gone. */
  readonly files: number | null
  readonly gzipBytes: number
}

/** The scripts each page of `pages` runs before it shows: its own, the shell's and the frame's. */
export const measurePages = async (
  dist: string,
  pages = PAGE_BUDGETS,
): Promise<ReadonlyArray<PageWeight>> => {
  const names = await Array.fromAsync(new Glob("*.js").scan(join(dist, "assets")))
  const known = new Set(names)
  const sizes = new Map<string, { readonly gzipBytes: number; readonly imports: string[] }>()
  const read = async (name: string) => {
    const cached = sizes.get(name)
    if (cached !== undefined) return cached
    const bytes = await Bun.file(join(dist, "assets", name)).bytes()
    const imports = [...new TextDecoder().decode(bytes).matchAll(STATIC_IMPORT)].flatMap((match) =>
      match[1] !== undefined && known.has(match[1]) ? [match[1]] : [],
    )
    const read = { gzipBytes: gzipSize(bytes), imports }
    sizes.set(name, read)
    return read
  }
  const html = await Bun.file(join(dist, "index.html")).text()
  const shell = shellAssets(html).flatMap((path) => {
    const name = path.replace(/^\/assets\//, "")
    return known.has(name) ? [name] : []
  })
  const weights: PageWeight[] = []
  for (const { page, chunk, framed, budget } of pages) {
    const own = names.filter((name) => name.startsWith(chunk))
    const seen = new Set<string>()
    const waiting = [
      ...shell,
      ...own,
      ...(framed ? names.filter((name) => name.startsWith(FRAME_CHUNK)) : []),
    ]
    let gzipBytes = 0
    for (let name = waiting.pop(); name !== undefined; name = waiting.pop()) {
      if (seen.has(name)) continue
      seen.add(name)
      const script = await read(name)
      gzipBytes += script.gzipBytes
      waiting.push(...script.imports)
    }
    weights.push({ page, budget, files: own.length === 0 ? null : seen.size, gzipBytes })
  }
  return weights
}

/** Measures the catalogs of a built `dist` directory, one per language. */
export const measureCatalogs = async (dist: string): Promise<ReadonlyArray<ShellAsset>> => {
  const files = await Array.fromAsync(new Glob("assets/locale-*.js").scan(dist))
  return Promise.all(
    files.toSorted().map(async (file) => ({
      path: `/${file}`,
      gzipBytes: gzipSize(await Bun.file(join(dist, file)).bytes()),
    })),
  )
}

/**
 * Heavy libraries that must only ever load on demand, each with a string found in its own code
 * and nowhere else (an error message or API name it ships), so a minified chunk still shows it.
 */
export const LAZY_LIBRARIES: ReadonlyArray<{ readonly name: string; readonly marker: string }> = [
  { name: "KaTeX", marker: "KaTeX parse error" },
  { name: "Mermaid", marker: "Syntax error in text" },
  { name: "DOMPurify", marker: "uponSanitizeElement" },
  // Generated answers: the parser loads with the first answer that has a block.
  { name: "OpenUI parser", marker: "lang_core_parser_parse_used" },
]

/** `library in path` for every lazy-only library whose code is in a shell file. */
export const lazyLibrariesInShell = async (
  dist: string,
  assets: ReadonlyArray<ShellAsset>,
): Promise<ReadonlyArray<string>> => {
  const found: string[] = []
  for (const { path } of assets) {
    const text = await Bun.file(join(dist, path)).text()
    for (const { name, marker } of LAZY_LIBRARIES) {
      if (text.includes(marker)) found.push(`${name} in ${path}`)
    }
  }
  return found
}

const kb = (bytes: number) => `${(bytes / 1024).toFixed(1)} KB`

if (import.meta.main) {
  const dist = join(import.meta.dir, "../apps/web/dist")
  if (!(await Bun.file(join(dist, "index.html")).exists())) {
    console.error("apps/web/dist/index.html is missing; run `bun run build:web` first.")
    process.exit(2)
  }
  const assets = await measureShell(dist)
  const total = assets.reduce((sum, asset) => sum + asset.gzipBytes, 0)
  const catalogs = await measureCatalogs(dist)
  const pages = await measurePages(dist)
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify({ total, budget: SHELL_BUDGET, assets, catalogs, pages }))
  } else {
    for (const asset of assets.toSorted((a, b) => b.gzipBytes - a.gzipBytes)) {
      console.log(`${kb(asset.gzipBytes).padStart(10)}  ${asset.path}`)
    }
    console.log(`${kb(total).padStart(10)}  app shell, gzipped (budget ${kb(SHELL_BUDGET)})`)
    for (const { path, gzipBytes } of catalogs) {
      console.log(`${kb(gzipBytes).padStart(10)}  ${path} (budget ${kb(CATALOG_BUDGET)})`)
    }
    for (const { page, files, gzipBytes, budget } of pages) {
      console.log(
        `${kb(gzipBytes).padStart(10)}  ${page}, all scripts in ${files ?? 0} files (budget ${kb(budget)})`,
      )
    }
  }
  const leaked = await lazyLibrariesInShell(dist, assets)
  for (const entry of leaked) {
    console.error(`${entry}: this library must load on demand, not with the app shell.`)
  }
  if (total > SHELL_BUDGET) {
    console.error(
      `The app shell is ${kb(total - SHELL_BUDGET)} over its ${kb(SHELL_BUDGET)} budget.`,
    )
  }
  const heavy = catalogs.filter((catalog) => catalog.gzipBytes > CATALOG_BUDGET)
  for (const { path, gzipBytes } of heavy) {
    console.error(
      `${path} is ${kb(gzipBytes - CATALOG_BUDGET)} over its ${kb(CATALOG_BUDGET)} budget.`,
    )
  }
  // A catalog in the shell, or renamed, would escape its budget.
  if (catalogs.length === 0) console.error("No assets/locale-*.js file: the catalogs moved.")
  const slow = pages.filter((page) => page.files === null || page.gzipBytes > page.budget)
  for (const { page, files, gzipBytes, budget } of slow) {
    console.error(
      files === null
        ? `${page} has no chunk of its own any more: the page moved.`
        : `${page} is ${kb(gzipBytes - budget)} over its ${kb(budget)} budget.`,
    )
  }
  const circles = await circularChunks(dist)
  for (const circle of circles) {
    console.error(`These files import each other in a circle: ${circle.join(", ")}.`)
  }
  if (
    circles.length > 0 ||
    total > SHELL_BUDGET ||
    leaked.length > 0 ||
    heavy.length > 0 ||
    slow.length > 0 ||
    catalogs.length === 0
  ) {
    process.exit(1)
  }
}
