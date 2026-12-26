/**
 * What a vault `.zip` imports as, decided from its directory alone, before any entry is read:
 * every entry name is checked (one unsafe path refuses the whole vault), the limits are applied to
 * the declared sizes, hidden and unsupported entries are left out, and the folders, notes and
 * attachments are laid out as the doc tree: folders as folders, every note as a doc in its folder.
 */
import type { ImportIssue } from "@audit/domain/docs/schema"
import {
  VAULT_MAX_NOTE_BYTES,
  VAULT_MAX_NOTES,
  VAULT_MAX_UNCOMPRESSED_BYTES,
  type VaultImportFailure,
} from "@audit/domain/docs/vault"
import { entryPath, folderOf, isHiddenEntry, isNotePath } from "./paths.ts"
import type { ZipEntry } from "../shared/zip.ts"

/** A file of the vault and the zip entry holding it. */
export interface PlannedFile {
  /** Its path inside the vault, without the vault's own top folder. */
  readonly path: string
  readonly entry: ZipEntry
}

export interface VaultPlan {
  /** The vault's name: its single top folder, or the zip's name. */
  readonly name: string
  /**
   * Every folder below the root holding a note (in it or below) or no file at all, parents first.
   * A folder of attachments alone is no folder.
   */
  readonly folders: ReadonlyArray<string>
  readonly notes: ReadonlyArray<PlannedFile>
  readonly attachments: ReadonlyArray<PlannedFile>
  /** The folders and notes directly in each folder (`""` is the root), in zip order. */
  readonly children: ReadonlyMap<string, ReadonlyArray<string>>
  readonly issues: ReadonlyArray<ImportIssue>
}

export type PlanResult =
  | { readonly ok: true; readonly plan: VaultPlan }
  | { readonly ok: false; readonly failure: VaultImportFailure }

interface Kept {
  readonly segments: ReadonlyArray<string>
  readonly directory: boolean
  readonly entry: ZipEntry
}

/**
 * Lays out a vault from its zip entries. `fallbackName` names a vault without a single top
 * folder; attachments over `uploadLimitBytes` are left out like any upload over the limit.
 */
export const planVault = (
  entries: ReadonlyArray<ZipEntry>,
  options: { readonly fallbackName: string; readonly uploadLimitBytes: number },
): PlanResult => {
  const issues: ImportIssue[] = []
  const issue = (code: ImportIssue["code"], path: string) =>
    issues.push({ code, path, subject: path })
  let declared = 0
  const kept: Kept[] = []
  const skippedHidden = new Set<string>()
  const seen = new Set<string>()
  for (const entry of entries) {
    const checked = entryPath(entry.name)
    if (!checked.ok) return { ok: false, failure: checked.failure }
    declared += entry.size
    if (declared > VAULT_MAX_UNCOMPRESSED_BYTES) return { ok: false, failure: "too_large" }
    const { segments, directory } = checked
    if (isHiddenEntry(segments)) {
      // One issue per hidden folder or file, not one per file inside `.obsidian/`.
      const hidden = segments.findIndex((segment) => isHiddenEntry([segment]))
      const path = segments.slice(0, hidden + 1).join("/")
      if (!skippedHidden.has(path)) {
        skippedHidden.add(path)
        issue("skipped_entry", path)
      }
      continue
    }
    const path = segments.join("/")
    if (entry.symlink || entry.encrypted || (entry.method !== 0 && entry.method !== 8)) {
      issue("unsupported_entry", path)
      continue
    }
    const key = `${directory ? "d" : "f"}${path.toLowerCase()}`
    if (seen.has(key)) {
      if (!directory) issue("duplicate_path", path)
      continue
    }
    seen.add(key)
    kept.push({ segments, directory, entry })
  }

  // A vault zipped as its folder: that folder is the vault.
  const top = kept[0]?.segments[0]
  const single =
    top !== undefined &&
    kept.every((item) => item.segments[0] === top && (item.directory || item.segments.length > 1))
  const name = single ? top : options.fallbackName
  const strip = single ? 1 : 0

  const notes: PlannedFile[] = []
  const attachments: PlannedFile[] = []
  /** Every directory of the vault, explicit or implied by a file's path, in zip order. */
  const directories: string[] = []
  const directorySet = new Set<string>()
  const addDirectory = (path: string): void => {
    if (path === "" || directorySet.has(path)) return
    addDirectory(folderOf(path))
    directorySet.add(path)
    directories.push(path)
  }
  /** Paths of every file kept or left out (a note or an attachment), to tell empty folders. */
  const files: string[] = []
  /** Folders and notes in zip order, as they first appear. */
  const order: string[] = []
  for (const item of kept) {
    const segments = item.segments.slice(strip)
    if (segments.length === 0) continue
    const path = segments.join("/")
    if (item.directory) {
      addDirectory(path)
      order.push(path)
      continue
    }
    addDirectory(folderOf(path))
    order.push(folderOf(path))
    files.push(path)
    if (isNotePath(path)) {
      if (item.entry.size > VAULT_MAX_NOTE_BYTES) {
        issue("note_too_large", path)
        continue
      }
      if (notes.length >= VAULT_MAX_NOTES) return { ok: false, failure: "too_many_notes" }
      notes.push({ path, entry: item.entry })
      order.push(path)
      continue
    }
    if (item.entry.size > options.uploadLimitBytes) {
      issue("attachment_too_large", path)
      continue
    }
    if (item.entry.size === 0) {
      issue("unsupported_entry", path)
      continue
    }
    attachments.push({ path, entry: item.entry })
  }

  // A folder is a folder when a note sits in it or below it, or when it holds no file at all (an
  // empty folder, as Obsidian shows it). One holding only attachments (`attachments/`) is not:
  // its files are imported, and an export writes them back there.
  const ancestors = (paths: ReadonlyArray<string>) => {
    const found = new Set<string>()
    for (const path of paths) {
      for (
        let folder = folderOf(path);
        folder !== "" && !found.has(folder);
        folder = folderOf(folder)
      ) {
        found.add(folder)
      }
    }
    return found
  }
  const notePaths = notes.map((note) => note.path)
  const holdsNote = ancestors(notePaths)
  const holdsFile = ancestors(files)
  const folderSet = new Set<string>()
  for (const directory of directories) {
    if (!holdsNote.has(directory) && holdsFile.has(directory)) continue
    for (let path = directory; path !== "" && !folderSet.has(path); path = folderOf(path)) {
      folderSet.add(path)
    }
  }
  const folders = directories.filter((directory) => folderSet.has(directory))
  const children = new Map<string, string[]>([["", []]])
  for (const folder of folders) children.set(folder, [])
  const placed = new Set<string>()
  const place = (path: string): void => {
    if (path === "" || placed.has(path)) return
    const parent = folderOf(path)
    place(parent)
    placed.add(path)
    children.get(parent)!.push(path)
  }
  const isNote = new Set(notePaths)
  for (const path of order) if (folderSet.has(path) || isNote.has(path)) place(path)
  return { ok: true, plan: { name, folders, notes, attachments, children, issues } }
}
