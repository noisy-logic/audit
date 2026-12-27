/**
 * The official components a server needs in its bundled folder to start: calendar, the assistant
 * and the graph, whose data it adopts at every start (`adoptBundledComponents`). Each is built once for
 * a given source and shared by every test process, then copied into each test's `componentsDir`.
 */
import { buildComponent } from "@audit/component-sdk/build"
import { createHash } from "node:crypto"
import { copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"

const root = join(import.meta.dir, "../../..")

/** Each bundled component with what its build reads: its own files and the libraries it bundles. */
const BUNDLED: Readonly<Record<string, ReadonlyArray<string>>> = {
  calendar: ["components/calendar", "packages/component-sdk/src"],
  assistant: ["components/assistant", "packages/component-sdk/src", "packages/genui/src"],
  graph: ["components/graph", "packages/component-sdk/src"],
}
const SKIPPED: Readonly<Record<string, true>> = { node_modules: true, test: true, dist: true }

const filesUnder = async (dir: string): Promise<ReadonlyArray<string>> => {
  const found: Array<string> = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (Object.hasOwn(SKIPPED, entry.name)) continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) found.push(...(await filesUnder(path)))
    else found.push(path)
  }
  return found.sort()
}

const sourceHash = async (sources: ReadonlyArray<string>) => {
  const hash = createHash("sha256")
  for (const source of sources) {
    for (const file of await filesUnder(join(root, source))) {
      hash
        .update(file.slice(root.length))
        .update("\0")
        .update(await readFile(file))
    }
  }
  return hash.digest("hex").slice(0, 16)
}

/** Builds `id` into a folder named by its sources' hash, unless a process already did. */
const build = async (id: string, sources: ReadonlyArray<string>): Promise<string> => {
  const dir = join(tmpdir(), `audit-${id}-${await sourceHash(sources)}`)
  const existing = await readdir(dir).catch(() => [] as Array<string>)
  const zip = existing.find((file) => file.endsWith(".zip"))
  if (zip !== undefined) return join(dir, zip)
  const staging = await mkdtemp(join(tmpdir(), `audit-${id}-build-`))
  const built = await buildComponent({ dir: join(root, "components", id), outDir: staging })
  // Another process may finish first: its folder is as good as this one.
  await rename(staging, dir).catch(() => rm(staging, { recursive: true, force: true }))
  return join(dir, basename(built.file))
}

const bundles = new Map<string, Promise<string>>()

/** The path of a bundled component's package, built on first use. */
export const bundledPackage = (id: string): Promise<string> => {
  let bundle = bundles.get(id)
  if (bundle === undefined) {
    bundle = build(id, BUNDLED[id] ?? [])
    bundles.set(id, bundle)
  }
  return bundle
}

/** Puts the official packages a server needs into `componentsDir`. */
export const addBundledComponents = async (componentsDir: string): Promise<void> => {
  await mkdir(componentsDir, { recursive: true })
  for (const id of Object.keys(BUNDLED)) {
    const file = await bundledPackage(id)
    await copyFile(file, join(componentsDir, basename(file)))
  }
}
