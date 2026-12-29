#!/usr/bin/env bun
/**
 * Builds a component package: `bun packages/component-sdk/src/build.ts <component dir> [--out <dir>]`.
 *
 * A component folder holds `audit-component.json` (the manifest as shipped, naming the built
 * files), and as needed `src/server.ts` (bundled for Bun with its dependencies into
 * `manifest.server`), `src/web.ts` (bundled for the browser into `manifest.web`),
 * `src/style.css` (into `manifest.style`) and `migrations/*.sql` (copied into
 * `manifest.migrations`). The manifest is checked as the server checks it, and the zip is written
 * deterministically: the same sources give the same bytes, so the same SHA-256.
 *
 * The web bundle (`src/web.ts` or `src/web.tsx`, see `@audit/component-sdk/web`) takes Solid, the
 * kit and web-core's language, toasts and announcements from the app (`SHARED_MODULES`): each such
 * import becomes a shim that reads the app's copy, and the bundle checks once, when it loads, that
 * the app runs the minor versions it was built against. An import of a module that keeps the
 * app's state, the rest of web-core, Kobalte or the router, fails the build and says what to use
 * instead (`refusedImport`). Its
 * `.tsx` files go through Solid's own JSX compiler. A web worker started as
 * `new Worker(new URL("./<name>.worker.ts", import.meta.url))` is bundled on its own into the
 * `chunks` folder, and the address rewritten to it; it must be started from code that loads with
 * `lazy` or `import()`, which lands in that folder too. The stylesheet is Tailwind: the component's
 * `x:`-prefixed classes found in `src/`, then `src/style.css`, all scoped to the component's own
 * elements (see `scopeStylesheet`).
 *
 * The package lands in `--out`, by default the `dist` folder next to the component's folder
 * (`components/dist`, the server's default `COMPONENTS_DIR`), as `<id>-<version>.zip`.
 */
import { ZipArchive, type ZipFile } from "@audit/application/shared/zip"
import { ComponentManifest, MANIFEST_FILE } from "@audit/domain/components/manifest"
import { zipArchiveLayer } from "@audit/infrastructure/zip"
import { compile, optimize } from "@tailwindcss/node"
import { Scanner } from "@tailwindcss/oxide"
import { transformAsync } from "@babel/core"
import type { BunPlugin } from "bun"
import { Effect, Schema, Stream } from "effect"
import { createHash } from "node:crypto"
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import { basename, dirname, join, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
// @ts-expect-error: the preset ships without types.
import solidPreset from "babel-preset-solid"
import {
  COMPONENT_CLASS_PREFIX,
  COMPONENT_SCOPE_ATTRIBUTE,
  COMPONENT_STYLE_LAYER,
  refusedImport,
  RUNTIME_KEY,
  SHARED_MODULES,
  type SharedModule,
  VERSIONED_PACKAGES,
} from "./shared.ts"

const isShared = (spec: string): spec is SharedModule =>
  (SHARED_MODULES as ReadonlyArray<string>).includes(spec)

const resolveFile = (spec: string) => fileURLToPath(import.meta.resolve(spec))

/**
 * A package's exports as a browser sees them, listed by a process of its own: Solid picks its
 * server build under Bun's default conditions, and a module keeps that choice for the process.
 */
const packageExportNames = async (spec: string): Promise<ReadonlyArray<string>> => {
  const list = `console.log(JSON.stringify(Object.keys(await import(${JSON.stringify(spec)}))))`
  const child = Bun.spawn([process.execPath, "--conditions=browser", "-e", list], {
    cwd: import.meta.dir,
    stdout: "pipe",
    stderr: "pipe",
  })
  const [names, problem, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  if (code !== 0) throw new Error(`Could not list the exports of ${spec}: ${problem}`)
  return JSON.parse(names) as ReadonlyArray<string>
}

const exportNames = new Map<string, Promise<ReadonlyArray<string>>>()

const PACKAGES_DIR = join(import.meta.dir, "../..")
const WEB_CORE_SRC = join(PACKAGES_DIR, "web-core", "src")

/**
 * The source of one of the app's shared modules. Read beside the SDK rather than through a
 * dependency: web-core depends on the SDK's web contract, and the cycle would be the only one.
 */
const appModuleSource = (spec: string): string => {
  const [, pkg = "", name = ""] = /^@audit\/(kit|web-core)\/(.+)$/.exec(spec) ?? []
  const file = name.endsWith(".ts") ? name : `${name}${pkg === "kit" ? ".tsx" : ".ts"}`
  return join(PACKAGES_DIR, pkg, "src", file)
}

/** The import name of a web-core source file (`…/web-core/src/docs/tree.ts` → `@audit/web-core/docs/tree`). */
const webCoreSpec = (path: string): string | undefined =>
  path.startsWith(`${WEB_CORE_SRC}/`)
    ? `@audit/web-core/${path.slice(WEB_CORE_SRC.length + 1).replace(/\.tsx?$/, "")}`
    : undefined

/** The exports of a shared module: the app's own modules read from their source, packages loaded. */
export const sharedExportNames = (spec: SharedModule): Promise<ReadonlyArray<string>> => {
  const known =
    exportNames.get(spec) ??
    (spec.startsWith("@audit/")
      ? Bun.file(appModuleSource(spec))
          .text()
          .then((source) => new Bun.Transpiler({ loader: "tsx" }).scan(source).exports)
      : packageExportNames(spec))
  exportNames.set(spec, known)
  return known
}

/** The versions of `VERSIONED_PACKAGES` this builder bundles against. */
export const builtVersions = async (): Promise<Readonly<Record<string, string>>> =>
  Object.fromEntries(
    await Promise.all(
      VERSIONED_PACKAGES.map(async (name) => {
        const manifest = (await Bun.file(resolveFile(`${name}/package.json`)).json()) as {
          version: string
        }
        return [name, manifest.version] as const
      }),
    ),
  )

/**
 * Reads the app's modules. Every shim imports it, so it runs once per bundle before any of the
 * component's code, and checks the versions then.
 */
const runtimeShim = (versions: Readonly<Record<string, string>>) => `
const runtime = globalThis[${JSON.stringify(RUNTIME_KEY)}]
if (runtime === undefined) throw new Error("This component runs only inside the audit app")
const built = ${JSON.stringify(versions)}
const minor = (version) => version.split(".").slice(0, 2).join(".")
for (const name of Object.keys(built)) {
  const running = runtime.versions[name] ?? "none"
  if (minor(running) !== minor(built[name]))
    throw new Error("This component was built for " + name + " " + built[name] + " and this app runs " + running + ": it needs a build for this version of audit")
}
export const sharedModule = (spec) => {
  const shared = runtime.load(spec)
  if (shared === undefined)
    throw new Error("This component needs the module " + spec + ", which this version of audit does not share")
  return shared
}
export const sharedExport = (shared, spec, name) => {
  if (!(name in shared))
    throw new Error("This component needs " + name + " from " + spec + ", which this version of audit does not have")
  return shared[name]
}
`

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/

/**
 * One shared module as a shim: it waits for the app's copy, then every export reads it, marked
 * pure so the bundler keeps only those the component uses, and only those are checked.
 */
const shimSource = (spec: SharedModule, names: ReadonlyArray<string>) => {
  const lines = [
    `import { sharedModule, sharedExport } from "audit-component-runtime"`,
    `const shared = await sharedModule(${JSON.stringify(spec)})`,
  ]
  names
    .filter((name) => IDENTIFIER.test(name) || name === "default")
    .forEach((name, index) => {
      lines.push(
        `const e${index} = /* @__PURE__ */ sharedExport(shared, ${JSON.stringify(spec)}, ${JSON.stringify(name)})`,
        name === "default" ? `export default e${index}` : `export { e${index} as ${name} }`,
      )
    })
  return lines.join("\n")
}

/** Solid's JSX compiler for the browser: DOM output, without development checks. */
const compileSolid = async (source: string, path: string): Promise<string> => {
  const result = await transformAsync(source, {
    filename: path,
    babelrc: false,
    configFile: false,
    parserOpts: { plugins: ["jsx", "typescript"] },
    presets: [[solidPreset, { generate: "dom", hydratable: false, dev: false }]],
  })
  if (result?.code == null) throw new Error(`Solid could not compile ${path}`)
  return result.code
}

/** A worker's address in a web module: `new URL("./<name>.worker.ts", import.meta.url)`. */
const WORKER_URL = /new URL\(\s*(["'])(\.{1,2}\/[^"']+\.worker\.ts)\1\s*,\s*import\.meta\.url\s*\)/g

/** Workers bundled for one web bundle, by source path: their chunk file. */
type Workers = ReadonlyMap<string, BundledFile>

/**
 * Bundles every worker the sources under `dir` start, each on its own, before the web bundle
 * (Bun cannot build inside a build's plugin). A worker is one of those sources: an address that
 * leaves `dir`, or names no file, fails the build.
 */
const buildWorkers = async (
  dir: string,
  versions: Readonly<Record<string, string>>,
): Promise<Workers> => {
  const paths = new Set<string>()
  for await (const file of new Bun.Glob("**/*.{ts,tsx}").scan({ cwd: dir, absolute: true })) {
    for (const match of (await Bun.file(file).text()).matchAll(WORKER_URL)) {
      const path = resolve(dirname(file), match[2] ?? "")
      if (!path.startsWith(`${resolve(dir)}${sep}`)) {
        throw new Error(`The worker ${match[2]} of ${file} is not among the component's sources`)
      }
      if (!(await Bun.file(path).exists())) {
        throw new Error(`The worker ${match[2]} of ${file} does not exist`)
      }
      paths.add(path)
    }
  }
  const workers = new Map<string, BundledFile>()
  for (const path of paths) {
    const [output] = await bundleBrowser(path, versions, workers, false)
    if (output === undefined) throw new Error(`Bundling the worker ${path} failed`)
    const hash = createHash("sha256").update(output.content).digest("hex").slice(0, 8)
    workers.set(path, {
      path: `${WEB_CHUNKS}/${basename(path, ".ts")}-${hash}.js`,
      content: output.content,
    })
  }
  return workers
}

/** Points each worker address in `source` (a module at `path`) at its built chunk. */
const linkWorkers = (source: string, path: string, workers: Workers): string =>
  source.replace(WORKER_URL, (_match, _quote, relative: string) => {
    const built = workers.get(resolve(dirname(path), relative))
    if (built === undefined) throw new Error(`The worker ${relative} of ${path} was not built`)
    return `new URL(${JSON.stringify(`./${basename(built.path)}`)}, import.meta.url)`
  })

/**
 * Replaces shared imports with shims, refuses modules that keep the app's state (also one a
 * bundled web-core helper imports by a relative path), takes the SDK's browser helpers from the
 * builder (a component needs no installed SDK), compiles JSX and points workers at their chunks.
 */
const webPlugin = (versions: Readonly<Record<string, string>>, workers: Workers): BunPlugin => ({
  name: "audit-component-web",
  setup(build) {
    build.onResolve({ filter: /^audit-component-runtime$/ }, (args) => ({
      path: args.path,
      namespace: "audit-runtime",
    }))
    build.onResolve({ filter: /^@audit\/component-sdk\/web(?:\/solid)?$/ }, (args) => ({
      path: resolveFile(args.path.endsWith("/solid") ? "./web-solid.ts" : "./web.ts"),
    }))
    const decide = (spec: string, importer: string) => {
      if (isShared(spec)) return { path: `${spec}.js`, namespace: "audit-shared" }
      const refusal = refusedImport(spec)
      if (refusal !== undefined) throw new Error(`${refusal} (imported by ${importer})`)
      // A web-core helper comes from the builder's own copy: a component need not install it.
      return spec.startsWith("@audit/web-core/") ? { path: appModuleSource(spec) } : undefined
    }
    build.onResolve(
      {
        filter:
          /^(?:solid-js|@audit\/(?:kit|web-core)|@kobalte|@tanstack\/(?:solid-router|query-core))(?:\/|$)/,
      },
      (args) => decide(args.path, args.importer),
    )
    // A bundled web-core helper's own imports (`./i18n.ts`) are judged as the same import by name.
    build.onResolve({ filter: /^\.\.?\// }, (args) => {
      const spec = webCoreSpec(resolve(dirname(args.importer), args.path))
      return spec === undefined ? undefined : decide(spec, args.importer)
    })
    build.onLoad({ filter: /.*/, namespace: "audit-runtime" }, () => ({
      contents: runtimeShim(versions),
      loader: "js",
    }))
    build.onLoad({ filter: /.*/, namespace: "audit-shared" }, async (args) => {
      const spec = args.path.slice(0, -".js".length) as SharedModule
      return { contents: shimSource(spec, await sharedExportNames(spec)), loader: "js" }
    })
    build.onLoad({ filter: /\.tsx$/ }, async (args) => ({
      contents: linkWorkers(
        await compileSolid(await Bun.file(args.path).text(), args.path),
        args.path,
        workers,
      ),
      loader: "ts",
    }))
    build.onLoad({ filter: /\.ts$/ }, async (args) => ({
      contents: linkWorkers(await Bun.file(args.path).text(), args.path, workers),
      loader: "ts",
    }))
  },
})

export interface BuildOptions {
  /** The component's folder. */
  readonly dir: string
  /** Where the zip goes; the `dist` folder beside the component's folder by default. */
  readonly outDir?: string
}

export interface BuiltPackage {
  readonly file: string
  readonly manifest: ComponentManifest
  readonly sha256: string
  readonly size: number
}

const exists = (path: string) => Bun.file(path).exists()

const firstExisting = async (paths: ReadonlyArray<string>) => {
  for (const path of paths) if (await exists(path)) return path
  return undefined
}

/** Folder of a web bundle's code-split chunks, beside its entry file. */
export const WEB_CHUNKS = "chunks"

export interface BundledFile {
  /** Relative to the entry's folder: the entry is `.`-free `<name>.js`, chunks `chunks/…`. */
  readonly path: string
  readonly content: Uint8Array
}

/**
 * Bundles one entry; fails with the bundler's messages. The server bundle is one ES module. The
 * web bundle is its entry first, then the chunks of its dynamic `import()`s (pages loaded only
 * when opened), which the entry imports relatively from `chunks/`.
 */
export const bundle = async (
  entry: string,
  target: "bun" | "browser",
): Promise<ReadonlyArray<BundledFile>> => {
  if (target === "browser") {
    const versions = await builtVersions()
    const workers = await buildWorkers(dirname(entry), versions)
    const files = await bundleBrowser(entry, versions, workers, true)
    const [web] = files
    const startedFromEntry = [...workers.values()].find(
      (worker) =>
        web !== undefined && new TextDecoder().decode(web.content).includes(basename(worker.path)),
    )
    if (startedFromEntry !== undefined) {
      throw new Error(
        `Bundling ${entry} failed: ${startedFromEntry.path} is started from the entry module; start a worker from code loaded with lazy() or import()`,
      )
    }
    return [...files, ...workers.values()]
  }
  return collect(
    entry,
    target,
    await Bun.build({
      // Bun throws on a failed build: the messages (a refused import, say) are in `errors`.
      throw: false,
      entrypoints: [entry],
      target,
      format: "esm",
      sourcemap: "none",
    }),
  )
}

/** A browser bundle: with `splitting`, its entry and the chunks of its `import()`s. */
const bundleBrowser = async (
  entry: string,
  versions: Readonly<Record<string, string>>,
  workers: Workers,
  splitting: boolean,
) =>
  collect(
    entry,
    "browser",
    await Bun.build({
      throw: false,
      entrypoints: [entry],
      target: "browser",
      format: "esm",
      splitting,
      naming: { entry: "[name].[ext]", chunk: `${WEB_CHUNKS}/[name]-[hash].[ext]` },
      sourcemap: "none",
      minify: true,
      plugins: [webPlugin(versions, workers)],
      define: { "process.env.NODE_ENV": JSON.stringify("production") },
    }),
  )

const collect = async (
  entry: string,
  target: "bun" | "browser",
  result: Bun.BuildOutput,
): Promise<ReadonlyArray<BundledFile>> => {
  const entries = result.outputs.filter((output) => output.kind === "entry-point")
  const chunks = result.outputs.filter((output) => output.kind === "chunk")
  if (!result.success || entries.length !== 1 || (target === "bun" && chunks.length > 0)) {
    const logs = result.logs.map((log) => String(log)).join("\n")
    throw new Error(`Bundling ${entry} failed${logs.length > 0 ? `:\n${logs}` : ""}`)
  }
  return Promise.all(
    [...entries, ...chunks].map(async (output) => ({
      path: output.path.replace(/^\.\//, ""),
      content: new Uint8Array(await output.arrayBuffer()),
    })),
  )
}

/** Index after the block or statement starting at `start`, skipping strings and comments. */
const endOfRule = (css: string, start: number): number => {
  let depth = 0
  for (let index = start; index < css.length; index++) {
    const char = css[index]
    if (char === '"' || char === "'") {
      index = css.indexOf(char, index + 1)
      if (index === -1) return css.length
    } else if (char === "/" && css[index + 1] === "*") {
      index = css.indexOf("*/", index + 2) + 1
      if (index === 0) return css.length
    } else if (char === "{") depth++
    else if (char === "}") {
      depth--
      if (depth === 0) return index + 1
    } else if (char === ";" && depth === 0) return index + 1
  }
  return css.length
}

/** At-rules that cannot be scoped to an element; they stay global (prefix their names). */
const GLOBAL_AT_RULE = /^@(?:property|keyframes|font-face|layer\s+properties|import|charset)\b/

/**
 * Scopes a component stylesheet: its rules apply only inside the element the app wraps the
 * component in (`[data-audit-component="<id>"]`), in a cascade layer after the app's own, and its
 * theme variables are set on that element instead of `:root`. `@property`, `@keyframes` and
 * `@font-face` cannot be scoped and stay global.
 */
export const scopeStylesheet = (css: string, id: string): string => {
  const global: string[] = []
  const scoped: string[] = []
  let index = 0
  while (index < css.length) {
    const rest = css.slice(index)
    const skipped = rest.match(/^(?:\s+|\/\*[\s\S]*?\*\/)/)
    if (skipped !== null) {
      index += skipped[0].length
      continue
    }
    const end = endOfRule(css, index)
    const rule = css.slice(index, end).trim()
    index = end
    if (GLOBAL_AT_RULE.test(rule)) global.push(rule)
    else scoped.push(rule.replace(/^:root\s*,\s*:host\s*\{/, ":scope {"))
  }
  if (scoped.length === 0) return global.join("\n")
  return [
    ...global,
    `@layer ${COMPONENT_STYLE_LAYER} {`,
    `@scope ([${COMPONENT_SCOPE_ATTRIBUTE}="${id}"]) {`,
    ...scoped,
    "}",
    "}",
  ].join("\n")
}

/**
 * Tailwind over the component's sources: the `x:`-prefixed classes it uses, then its own
 * `src/style.css`, scoped to the component.
 */
export const buildStylesheet = async (dir: string, id: string, ownCss: string) => {
  const input = [
    `@import ${JSON.stringify(resolveFile("tailwindcss/theme.css"))} prefix(${COMPONENT_CLASS_PREFIX});`,
    "@tailwind utilities;",
    ownCss,
  ].join("\n")
  const source = join(dir, "src")
  const compiler = await compile(input, { base: source, onDependency: () => {} })
  const scanner = new Scanner({ sources: [{ base: source, pattern: "**/*", negated: false }] })
  const css = optimize(compiler.build(scanner.scan()), { minify: false }).code
  return new TextEncoder().encode(scopeStylesheet(css, id))
}

const checkManifest = (raw: unknown) => {
  const decoded = Schema.decodeUnknownResult(ComponentManifest)(raw, { onExcessProperty: "error" })
  if (decoded._tag === "Failure") throw new Error(`${MANIFEST_FILE}: ${decoded.failure.message}`)
  return decoded.success
}

const zipBytes = (files: ReadonlyArray<ZipFile>) =>
  Effect.gen(function* () {
    const archive = yield* ZipArchive
    const chunks = yield* Stream.runCollect(archive.write(Stream.fromIterable(files)))
    return new Uint8Array(
      yield* Effect.promise(() =>
        new Blob(chunks as ConstructorParameters<typeof Blob>[0]).arrayBuffer(),
      ),
    )
  }).pipe(Effect.provide(zipArchiveLayer), Effect.runPromise)

export const buildComponent = async (options: BuildOptions): Promise<BuiltPackage> => {
  const dir = resolve(options.dir)
  const manifestText = await readFile(join(dir, MANIFEST_FILE), "utf8")
  const manifest = checkManifest(JSON.parse(manifestText))
  const files = new Map<string, { content: Uint8Array; compress: boolean }>()
  files.set(MANIFEST_FILE, { content: new TextEncoder().encode(manifestText), compress: true })

  if (manifest.server !== undefined) {
    const entry = await firstExisting(
      ["server.ts", "server.tsx", "server.js"].map((name) => join(dir, "src", name)),
    )
    if (entry === undefined)
      throw new Error(`${MANIFEST_FILE} names a server file, but src/server.ts is missing`)
    const [server] = await bundle(entry, "bun")
    if (server !== undefined)
      files.set(manifest.server, { content: server.content, compress: true })
  }
  if (manifest.web !== undefined) {
    const entry = await firstExisting(
      ["web.ts", "web.tsx", "web.js"].map((name) => join(dir, "src", name)),
    )
    if (entry === undefined)
      throw new Error(`${MANIFEST_FILE} names a web file, but src/web.ts or src/web.tsx is missing`)
    const [web, ...chunks] = await bundle(entry, "browser")
    if (web !== undefined) files.set(manifest.web, { content: web.content, compress: true })
    const folder = dirname(manifest.web)
    for (const chunk of chunks) {
      files.set(folder === "." ? chunk.path : `${folder}/${chunk.path}`, {
        content: chunk.content,
        compress: true,
      })
    }
  }
  if (manifest.style !== undefined) {
    const style = join(dir, "src", "style.css")
    if (!(await exists(style)))
      throw new Error(`${MANIFEST_FILE} names a stylesheet, but src/style.css is missing`)
    files.set(manifest.style, {
      content: await buildStylesheet(dir, manifest.id, await Bun.file(style).text()),
      compress: true,
    })
  } else if (manifest.web !== undefined) {
    // Without a stylesheet its `x:` classes would draw unstyled, and nothing would say why.
    const css = new TextDecoder().decode(await buildStylesheet(dir, manifest.id, ""))
    if (css.includes(`.${COMPONENT_CLASS_PREFIX}\\:`))
      throw new Error(
        `${MANIFEST_FILE} names no stylesheet, but src uses ${COMPONENT_CLASS_PREFIX}: classes: add "style": "style.css" and src/style.css`,
      )
  }
  if (manifest.migrations !== undefined) {
    const folder = join(dir, "migrations")
    const names = (await readdir(folder).catch(() => [])).filter((name) => name.endsWith(".sql"))
    for (const name of names) {
      files.set(`${manifest.migrations}/${name}`, {
        content: await Bun.file(join(folder, name)).bytes(),
        compress: true,
      })
    }
  }

  const ordered = [...files]
    .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([path, file]) => ({ path, ...file }))
  const zip = await zipBytes(ordered)
  const outDir = resolve(options.outDir ?? join(dirname(dir), "dist"))
  await mkdir(outDir, { recursive: true })
  const file = join(outDir, `${manifest.id}-${manifest.version}.zip`)
  await writeFile(file, zip)
  return {
    file,
    manifest,
    sha256: createHash("sha256").update(zip).digest("hex"),
    size: zip.byteLength,
  }
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    args: Bun.argv.slice(2),
    options: { out: { type: "string" } },
    allowPositionals: true,
  })
  const [dir] = positionals
  if (dir === undefined || positionals.length > 1) {
    console.error("usage: bun packages/component-sdk/src/build.ts <component dir> [--out <dir>]")
    process.exit(1)
  }
  try {
    const built = await buildComponent({
      dir,
      ...(values.out === undefined ? {} : { outDir: values.out }),
    })
    console.log(`${basename(built.file)}  ${built.size} bytes  sha256 ${built.sha256}`)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}
