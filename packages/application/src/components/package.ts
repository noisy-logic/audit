/**
 * Reads a component package and refuses one that is not safe to store or unpack: larger than
 * 25 MB packed or 100 MB unpacked, an absolute or `..` path, a symbolic link, an encrypted entry,
 * a manifest that does not check, a file the manifest names but the package lacks, or an engine
 * range this server is not in.
 */
import {
  ComponentManifest,
  isPackagePath,
  MANIFEST_FILE,
  manifestVersionProblem,
} from "@audit/domain/components/manifest"
import {
  COMPONENT_MAX_ENTRIES,
  COMPONENT_MAX_MANIFEST_BYTES,
  COMPONENT_MAX_PACKED_BYTES,
  COMPONENT_MAX_UNPACKED_BYTES,
} from "@audit/domain/components/schema"
import { parseRange, parseVersion, satisfies } from "@audit/domain/components/semver"
import { ValidationError } from "@audit/domain/errors"
import { createHash } from "node:crypto"
import { Effect, Schema } from "effect"
import { ZipArchive, type ZipArchiveError, type ZipEntry } from "../shared/zip.ts"
import type { ComponentMigrationFile } from "./ports.ts"

export interface InspectedPackage {
  readonly manifest: ComponentManifest
  readonly bytes: Uint8Array
  readonly sha256: string
  readonly migrations: ReadonlyArray<ComponentMigrationFile>
}

const refuse = (message: string) => new ValidationError({ message, field: "file" })

const zipProblem = (error: ZipArchiveError) =>
  refuse(
    error.reason === "too_many_entries"
      ? `The package has more than ${COMPONENT_MAX_ENTRIES} files`
      : error.reason === "unsupported"
        ? `The package uses an unsupported zip feature${error.entry === "" ? "" : ` (${error.entry})`}`
        : error.reason === "corrupt"
          ? `The package is damaged${error.entry === "" ? "" : ` (${error.entry})`}`
          : "The package is not a zip file",
  )

export const sha256Hex = (bytes: Uint8Array | string): string =>
  createHash("sha256").update(bytes).digest("hex")

/** The entry names of a package, refusing any entry that may not be unpacked. */
const checkEntries = (entries: ReadonlyArray<ZipEntry>) =>
  Effect.gen(function* () {
    let unpacked = 0
    const files = new Map<string, ZipEntry>()
    for (const entry of entries) {
      if (entry.symlink) return yield* refuse(`The package contains a symbolic link: ${entry.name}`)
      if (entry.encrypted)
        return yield* refuse(`The package contains an encrypted file: ${entry.name}`)
      const path = entry.directory ? entry.name.slice(0, -1) : entry.name
      if (!isPackagePath(path)) {
        return yield* refuse(
          `The package contains an unsafe path: ${entry.name} (paths must be relative, without '..', using letters, digits, '.', '_' and '-')`,
        )
      }
      if (entry.directory) continue
      if (files.has(path)) return yield* refuse(`The package contains ${path} twice`)
      unpacked += entry.size
      if (unpacked > COMPONENT_MAX_UNPACKED_BYTES) {
        return yield* refuse("The package unpacks to more than 100 MB")
      }
      files.set(path, entry)
    }
    return files
  })

/** Checks `zip` as a package for an audit server at `appVersion`. */
export const inspectPackage = (zip: Blob, appVersion: string) =>
  Effect.gen(function* () {
    if (zip.size > COMPONENT_MAX_PACKED_BYTES) {
      return yield* refuse("The package is larger than 25 MB")
    }
    const archive = yield* ZipArchive
    const entries = yield* archive
      .list(zip, { maxEntries: COMPONENT_MAX_ENTRIES })
      .pipe(Effect.mapError(zipProblem))
    const files = yield* checkEntries(entries)
    const read = (entry: ZipEntry) => archive.read(zip, entry).pipe(Effect.mapError(zipProblem))
    const text = (entry: ZipEntry) =>
      read(entry).pipe(Effect.map((bytes) => new TextDecoder().decode(bytes)))

    const manifestEntry = files.get(MANIFEST_FILE)
    if (manifestEntry === undefined) {
      return yield* refuse(`The package has no ${MANIFEST_FILE} at its root`)
    }
    if (manifestEntry.size > COMPONENT_MAX_MANIFEST_BYTES) {
      return yield* refuse(`${MANIFEST_FILE} is larger than 256 KB`)
    }
    const json = yield* text(manifestEntry).pipe(
      Effect.flatMap((raw) =>
        Effect.try({
          try: (): unknown => JSON.parse(raw),
          catch: () => refuse(`${MANIFEST_FILE} is not valid JSON`),
        }),
      ),
    )
    const versionProblem = manifestVersionProblem(json)
    if (versionProblem !== null) return yield* refuse(`${MANIFEST_FILE}: ${versionProblem}`)
    const manifest = yield* Schema.decodeUnknownEffect(ComponentManifest)(json, {
      onExcessProperty: "error",
    }).pipe(Effect.mapError((issue) => refuse(`${MANIFEST_FILE}: ${issue.message}`)))

    for (const key of ["server", "web", "style"] as const) {
      const path = manifest[key]
      if (path !== undefined && !files.has(path)) {
        return yield* refuse(
          `${MANIFEST_FILE} names ${path} as its ${key} file, which the package lacks`,
        )
      }
    }

    const running = parseVersion(appVersion)
    const range = parseRange(manifest.engines.audit)
    if (running === null || range === null || !satisfies(running, range)) {
      return yield* refuse(
        `${manifest.name} ${manifest.version} needs audit ${manifest.engines.audit}; this server is ${appVersion}`,
      )
    }

    const folder = manifest.migrations
    const migrationEntries =
      folder === undefined
        ? []
        : [...files]
            .filter(([path]) => path.startsWith(`${folder}/`) && path.endsWith(".sql"))
            .filter(([path]) => !path.slice(folder.length + 1).includes("/"))
            .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    const migrations: Array<ComponentMigrationFile> = []
    for (const [path, entry] of migrationEntries) {
      const sql = yield* text(entry)
      migrations.push({ name: path.slice(folder!.length + 1), sql, hash: sha256Hex(sql) })
    }

    const bytes = new Uint8Array(yield* Effect.promise(() => zip.arrayBuffer()))
    return { manifest, bytes, sha256: sha256Hex(bytes), migrations } satisfies InspectedPackage
  })
