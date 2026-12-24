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
 * The package lands in `--out`, by default the `dist` folder next to the component's folder
 * (`components/dist`, the server's default `COMPONENTS_DIR`), as `<id>-<version>.zip`.
 */
import { ZipArchive, type ZipFile } from "@audit/application/shared/zip"
import { ComponentManifest, MANIFEST_FILE } from "@audit/domain/components/manifest"
import { zipArchiveLayer } from "@audit/infrastructure/zip"
import { Effect, Schema, Stream } from "effect"
import { createHash } from "node:crypto"
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import { basename, dirname, join, resolve } from "node:path"
import { parseArgs } from "node:util"

/**
 * Modules the web bundle leaves to the app instead of bundling: none yet. Which shared modules
 * the app provides (React, the UI kit) is decided with the web host; this is the one place to
 * name them.
 */
export const webExternals = (): ReadonlyArray<string> => []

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

/** Bundles one entry into a single ES module; fails with the bundler's messages. */
const bundle = async (
  entry: string,
  target: "bun" | "browser",
  external: ReadonlyArray<string>,
) => {
  const result = await Bun.build({
    entrypoints: [entry],
    target,
    format: "esm",
    splitting: false,
    sourcemap: "none",
    minify: target === "browser",
    external: [...external],
  })
  const [output] = result.outputs
  if (!result.success || output === undefined || result.outputs.length !== 1) {
    const logs = result.logs.map((log) => String(log)).join("\n")
    throw new Error(`Bundling ${entry} failed${logs.length > 0 ? `:\n${logs}` : ""}`)
  }
  return new Uint8Array(await output.arrayBuffer())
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
    return new Uint8Array(yield* Effect.promise(() => new Blob(chunks).arrayBuffer()))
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
    files.set(manifest.server, { content: await bundle(entry, "bun", []), compress: true })
  }
  if (manifest.web !== undefined) {
    const entry = await firstExisting(
      ["web.tsx", "web.ts", "web.js"].map((name) => join(dir, "src", name)),
    )
    if (entry === undefined)
      throw new Error(`${MANIFEST_FILE} names a web file, but src/web.tsx is missing`)
    files.set(manifest.web, {
      content: await bundle(entry, "browser", webExternals()),
      compress: true,
    })
  }
  if (manifest.style !== undefined) {
    const style = join(dir, "src", "style.css")
    if (!(await exists(style)))
      throw new Error(`${MANIFEST_FILE} names a stylesheet, but src/style.css is missing`)
    files.set(manifest.style, { content: await Bun.file(style).bytes(), compress: true })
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
