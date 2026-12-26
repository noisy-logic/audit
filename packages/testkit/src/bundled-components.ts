/**
 * The official components a server needs in its bundled folder to start: calendar, whose data it
 * adopts at every start (`adoptBundledComponents`). Built once for a given source and shared by
 * every test process, then copied into each test's `componentsDir`.
 */
import { buildComponent } from "@audit/component-sdk/build"
import { createHash } from "node:crypto"
import { copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"

const root = join(import.meta.dir, "../../..")

/** What the build reads: the component's own files and the SDK it is bundled with. */
const SOURCES = ["components/calendar", "packages/component-sdk/src"]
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

const sourceHash = async () => {
  const hash = createHash("sha256")
  for (const source of SOURCES) {
    for (const file of await filesUnder(join(root, source))) {
      hash
        .update(file.slice(root.length))
        .update("\0")
        .update(await readFile(file))
    }
  }
  return hash.digest("hex").slice(0, 16)
}

/** Builds calendar into a folder named by its sources' hash, unless a process already did. */
const build = async (): Promise<string> => {
  const dir = join(tmpdir(), `audit-calendar-${await sourceHash()}`)
  const existing = await readdir(dir).catch(() => [] as Array<string>)
  const zip = existing.find((file) => file.endsWith(".zip"))
  if (zip !== undefined) return join(dir, zip)
  const staging = await mkdtemp(join(tmpdir(), "audit-calendar-build-"))
  const built = await buildComponent({ dir: join(root, "components/calendar"), outDir: staging })
  // Another process may finish first: its folder is as good as this one.
  await rename(staging, dir).catch(() => rm(staging, { recursive: true, force: true }))
  return join(dir, basename(built.file))
}

let calendar: Promise<string> | undefined

/** The calendar package's path, built on first use. */
export const calendarBundle = (): Promise<string> => (calendar ??= build())

/** Puts the official packages a server needs into `componentsDir`. */
export const addBundledComponents = async (componentsDir: string): Promise<void> => {
  const file = await calendarBundle()
  await mkdir(componentsDir, { recursive: true })
  await copyFile(file, join(componentsDir, basename(file)))
}
