#!/usr/bin/env bun
/**
 * Builds a component package: `bun packages/component-sdk/src/build.ts <component dir> [--out <dir>]`.
 *
 * A component folder holds `audit-component.json` (the manifest as shipped, naming the built
 * files), and as needed `src/server.ts` (bundled for Bun with its dependencies into
 * `manifest.server`), `src/web.ts` or `src/web.tsx` (bundled for the browser into `manifest.web`),
 * `src/style.css` (into `manifest.style`) and `migrations/*.sql` (copied into
 * `manifest.migrations`). The manifest is checked as the server checks it, and the zip is written
 * deterministically: the same sources give the same bytes, so the same SHA-256.
 *
 * The web bundle takes React, TanStack Query and the UI kit from the app (`SHARED_MODULES`): each
 * such import becomes a shim that reads the app's copy, and asks only for the exports the bundle
 * uses, so a bundle that needs something the app lacks fails with a message naming it. The
 * stylesheet is Tailwind: the component's `x:`-prefixed classes found in `src/`, with the kit's
 * tokens, then `src/style.css`, all scoped to the component's own elements (see `scopeStylesheet`).
 *
 * The package lands in `--out`, by default the `dist` folder next to the component's folder
 * (`components/dist`, the server's default `COMPONENTS_DIR`), as `<id>-<version>.zip`.
 */
import { ZipArchive, type ZipFile } from "@audit/application/shared/zip"
import { ComponentManifest, MANIFEST_FILE } from "@audit/domain/components/manifest"
import { zipArchiveLayer } from "@audit/infrastructure/zip"
import { compile, optimize } from "@tailwindcss/node"
import { Scanner } from "@tailwindcss/oxide"
import type { BunPlugin } from "bun"
import { Effect, Schema, Stream } from "effect"
import { createHash } from "node:crypto"
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import { basename, dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import {
  APP_OWNED_IMPORT,
  COMPONENT_CLASS_PREFIX,
  COMPONENT_SCOPE_ATTRIBUTE,
  COMPONENT_STYLE_LAYER,
  RUNTIME_KEY,
  SHARED_MODULES,
  type SharedModule,
} from "./shared.ts"

/** Modules the web bundle takes from the app instead of bundling them. */
export const webExternals = (): ReadonlyArray<SharedModule> => SHARED_MODULES

const isShared = (path: string): path is SharedModule =>
  (SHARED_MODULES as ReadonlyArray<string>).includes(path)

/**
 * A package's exports, listed by a process of its own: React and TanStack Query decide on import
 * whether they run in a browser, and would keep that answer for the rest of the caller's process.
 */
const packageExportNames = async (spec: string): Promise<ReadonlyArray<string>> => {
  const list = `console.log(JSON.stringify(Object.keys(await import(${JSON.stringify(spec)}))))`
  const child = Bun.spawn([process.execPath, "-e", list], {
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

const packageExports = new Map<string, Promise<ReadonlyArray<string>>>()

/**
 * The exports a shared module has, as this repository's copy has them: kit modules are read from
 * their source, packages are loaded once.
 */
export const sharedExportNames = async (spec: SharedModule): Promise<ReadonlyArray<string>> => {
  if (spec.startsWith("@audit/ui/")) {
    const source = await Bun.file(fileURLToPath(import.meta.resolve(spec))).text()
    return new Bun.Transpiler({ loader: "tsx" }).scan(source).exports
  }
  const known = packageExports.get(spec) ?? packageExportNames(spec)
  packageExports.set(spec, known)
  return known
}

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/

/** Reads the app's modules; the shims import it. */
const RUNTIME_SHIM = `
const runtime = () => {
  const value = globalThis[${JSON.stringify(RUNTIME_KEY)}]
  if (value === undefined) throw new Error("This component runs only inside the audit app")
  return value
}
export const sharedModule = (spec) => {
  const shared = runtime().modules[spec]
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

/**
 * One shared module as a shim: every export reads the app's copy, marked pure so the bundler keeps
 * only those the component uses, and only those are checked when the bundle loads.
 */
const shimSource = (spec: SharedModule, names: ReadonlyArray<string>) => {
  const lines = [
    `import { sharedModule, sharedExport } from "audit-component-runtime"`,
    `const shared = sharedModule(${JSON.stringify(spec)})`,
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

/** Replaces shared imports with shims and refuses app-owned modules the app does not share. */
const sharedModulesPlugin: BunPlugin = {
  name: "audit-shared-modules",
  setup(build) {
    build.onResolve({ filter: /^audit-component-runtime$/ }, (args) => ({
      path: args.path,
      namespace: "audit-runtime",
    }))
    // The SDK's browser helpers come with the builder, so a component needs no installed SDK.
    build.onResolve({ filter: /^@audit\/component-sdk\/(?:web|shared)$/ }, (args) => ({
      path: fileURLToPath(
        import.meta.resolve(`./${args.path.slice("@audit/component-sdk/".length)}.ts`),
      ),
    }))
    build.onResolve({ filter: APP_OWNED_IMPORT }, (args) => {
      if (!isShared(args.path)) {
        throw new Error(
          `${args.path} is not one of the modules the app shares with components (${SHARED_MODULES.join(", ")}); a copy of it would break React or the kit`,
        )
      }
      return { path: `${args.path}.js`, namespace: "audit-shared" }
    })
    build.onLoad({ filter: /.*/, namespace: "audit-runtime" }, () => ({
      contents: RUNTIME_SHIM,
      loader: "js",
    }))
    build.onLoad({ filter: /.*/, namespace: "audit-shared" }, async (args) => {
      const spec = args.path.slice(0, -".js".length) as SharedModule
      return { contents: shimSource(spec, await sharedExportNames(spec)), loader: "js" }
    })
  },
}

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
  const result = await Bun.build({
    // Bun throws on a failed build: the messages (a refused import, say) are in `errors`.
    throw: false,
    entrypoints: [entry],
    target,
    format: "esm",
    splitting: target === "browser",
    naming: { entry: "[name].[ext]", chunk: `${WEB_CHUNKS}/[name]-[hash].[ext]` },
    sourcemap: "none",
    minify: target === "browser",
    ...(target === "browser"
      ? {
          plugins: [sharedModulesPlugin],
          jsx: { runtime: "automatic", importSource: "react", development: false },
          define: { "process.env.NODE_ENV": JSON.stringify("production") },
        }
      : {}),
  })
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

const resolveFile = (spec: string) => fileURLToPath(import.meta.resolve(spec))

/**
 * Tailwind over the component's sources: the `x:`-prefixed classes it uses, with the kit's tokens
 * (`x:bg-surface`, `x:text-fg-muted`), then its own `src/style.css`, scoped to the component.
 */
export const buildStylesheet = async (dir: string, id: string, ownCss: string) => {
  const input = [
    `@import ${JSON.stringify(resolveFile("tailwindcss/theme.css"))} prefix(${COMPONENT_CLASS_PREFIX});`,
    `@import ${JSON.stringify(resolveFile("@audit/ui/theme.css"))};`,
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
      ["web.tsx", "web.ts", "web.js"].map((name) => join(dir, "src", name)),
    )
    if (entry === undefined)
      throw new Error(`${MANIFEST_FILE} names a web file, but src/web.tsx is missing`)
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
