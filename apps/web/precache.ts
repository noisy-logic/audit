/**
 * Which build files the service worker precaches. Everything the app itself loads (the shell and
 * every route, so the app keeps working offline) is precached; libraries the app only imports on
 * demand by package name (`import("katex")`, `import("mermaid")`, `import("dompurify")`), with
 * the chunks and fonts only they use, are not: they are fetched on first use and then kept by the
 * worker's runtime cache (`src/sw.ts`), instead of every visitor downloading megabytes up front.
 */

/** The parts of a Rollup/Rolldown output file this needs. */
export interface BuiltChunk {
  readonly type: "chunk"
  readonly fileName: string
  readonly isEntry: boolean
  readonly isDynamicEntry: boolean
  readonly facadeModuleId: string | null
  readonly imports: ReadonlyArray<string>
  readonly dynamicImports: ReadonlyArray<string>
  readonly viteMetadata?: {
    readonly importedCss: ReadonlySet<string>
    readonly importedAssets: ReadonlySet<string>
  }
}
export interface BuiltAsset {
  readonly type: "asset"
  readonly fileName: string
}
export type BuiltFile = BuiltChunk | BuiltAsset

const isLibrary = (moduleId: string | null) => moduleId?.includes("/node_modules/") === true

/** The JS chunks, CSS and assets only reachable through an on-demand library import. */
export const lazyLibraryFiles = (bundle: Readonly<Record<string, BuiltFile>>): Set<string> => {
  const chunks = Object.values(bundle).filter((file): file is BuiltChunk => file.type === "chunk")
  const byName = new Map(chunks.map((chunk) => [chunk.fileName, chunk]))

  // What the app reaches: entries and its own lazy routes and components, with everything they
  // import statically, and app code they load on demand. A library's dynamic entry is not followed.
  const kept = new Set<string>()
  const visit = (chunk: BuiltChunk) => {
    if (kept.has(chunk.fileName)) return
    kept.add(chunk.fileName)
    for (const name of chunk.imports) {
      const next = byName.get(name)
      if (next !== undefined) visit(next)
    }
    for (const name of chunk.dynamicImports) {
      const next = byName.get(name)
      if (next !== undefined && !isLibrary(next.facadeModuleId)) visit(next)
    }
  }
  for (const chunk of chunks) {
    if (chunk.isEntry || (chunk.isDynamicEntry && !isLibrary(chunk.facadeModuleId))) visit(chunk)
  }

  const keptAssets = new Set<string>()
  for (const chunk of chunks) {
    if (!kept.has(chunk.fileName)) continue
    for (const name of chunk.viteMetadata?.importedCss ?? []) keptAssets.add(name)
    for (const name of chunk.viteMetadata?.importedAssets ?? []) keptAssets.add(name)
  }
  const lazy = new Set<string>()
  for (const chunk of chunks) {
    if (kept.has(chunk.fileName)) continue
    lazy.add(chunk.fileName)
    for (const name of chunk.viteMetadata?.importedCss ?? []) {
      if (!keptAssets.has(name)) lazy.add(name)
    }
    for (const name of chunk.viteMetadata?.importedAssets ?? []) {
      if (!keptAssets.has(name)) lazy.add(name)
    }
  }
  return lazy
}

/** A chunk this large that not every screen needs is cached when its page first opens. */
export const HEAVY_CHUNK_BYTES = 100 * 1024

/** The parts of an output chunk `heavyPageFiles` needs. */
export interface SizedChunk extends BuiltChunk {
  readonly code: string
}

/**
 * Large chunks only some pages load (the editor engine, the source editor, the graph): left to the
 * worker's runtime cache, so a first visit does not download them all after the page. What every
 * screen loads (the entry and the `app`, `public` and `kit` groups, see `chunks.ts`) and their
 * imports stay precached, however large.
 */
export const heavyPageFiles = (
  bundle: Readonly<Record<string, BuiltFile>>,
  maxBytes = HEAVY_CHUNK_BYTES,
): Set<string> => {
  const chunks = Object.values(bundle).filter((file): file is SizedChunk => file.type === "chunk")
  const byName = new Map(chunks.map((chunk) => [chunk.fileName, chunk]))
  const core = new Set<string>()
  const visit = (name: string) => {
    if (core.has(name)) return
    core.add(name)
    for (const next of byName.get(name)?.imports ?? []) visit(next)
  }
  for (const chunk of chunks) {
    if (chunk.isEntry || /^assets\/(?:app|public|kit)-/.test(chunk.fileName)) visit(chunk.fileName)
  }
  return new Set(
    chunks
      .filter(
        (chunk) =>
          !core.has(chunk.fileName) &&
          // Catalogs: the worker keeps the reader's own (`@audit/web-core/precache-entries`).
          !chunk.fileName.startsWith("assets/locale-") &&
          chunk.code.length > maxBytes,
      )
      .map((chunk) => chunk.fileName),
  )
}
