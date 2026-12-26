/**
 * Folder paths where the interface names a doc: the quick switcher's path search (`folder/no`, as
 * in Obsidian) and the path beside each hit, breadcrumbs, and tab titles that add the folder when
 * two open notes share a name.
 */
import type { DocSwitchHit, FolderCrumb } from "@audit/domain/docs/schema"
import { folderHref } from "../entity-links.ts"
import { matchesInOrder } from "./tree.ts"

/** Shown for a folder the reader cannot see. */
export const HIDDEN_FOLDER = "…"

/**
 * A quick switcher query split as Obsidian reads one: before the last `/` are folder parts, after
 * it the name. The name goes to the server (`text`); the folder parts filter its answers by path.
 */
export interface SwitcherQuery {
  readonly text: string
  readonly folders: ReadonlyArray<string>
}

export const parseSwitcherQuery = (input: string): SwitcherQuery => {
  const parts = input.split("/")
  const text = (parts.pop() ?? "").trim()
  const folders = parts.map((part) => part.trim().toLowerCase()).filter((part) => part !== "")
  return { text, folders }
}

/** Whether a hit's folders hold the query's folder parts, in order (`work/no` in `Work/2026`). */
export const matchesSwitcherPath = (query: SwitcherQuery, hit: DocSwitchHit): boolean =>
  query.folders.length === 0 || matchesInOrder(hit.folderPath, query.folders)

/** The hits a query keeps, in the server's order. */
export const filterSwitcherHits = (
  query: SwitcherQuery,
  hits: ReadonlyArray<DocSwitchHit>,
): ReadonlyArray<DocSwitchHit> => hits.filter((hit) => matchesSwitcherPath(query, hit))

/** The path shown under a hit, `Folder/Sub`, with `…` for a folder the reader cannot see. */
export const pathLabel = (folders: ReadonlyArray<string | null>): string =>
  folders.map((folder) => folder ?? HIDDEN_FOLDER).join("/")

/** One breadcrumb: a folder above the item, linked when the reader can see it. */
export interface Breadcrumb {
  readonly id: string
  readonly label: string
  readonly href: string | null
}

/** Breadcrumbs from a doc's or folder's `path` (`DocDetail.path`, `FolderDetail.path`). */
export const breadcrumbs = (
  path: ReadonlyArray<FolderCrumb>,
  projectSlug: string | null,
): ReadonlyArray<Breadcrumb> =>
  path.map((crumb) => ({
    id: crumb.id,
    label: crumb.title ?? HIDDEN_FOLDER,
    href: crumb.title === null ? null : folderHref(crumb.id, projectSlug),
  }))

/** An open tab's doc: its title and the folders above it, outermost first. */
export interface TabDoc {
  readonly id: string
  readonly title: string
  readonly path: ReadonlyArray<string | null>
}

/** A tab's title and, when another open note has the same name, the folders that tell them apart. */
export interface TabTitle {
  readonly title: string
  readonly folder: string | null
}

/**
 * Tab titles as Obsidian shows them: the note's name, and for notes sharing a name (ignoring
 * case) as many of the folders above each as tell them apart, nearest last (`Work/2026`).
 */
export const tabTitles = (docs: ReadonlyArray<TabDoc>): ReadonlyMap<string, TabTitle> => {
  const byName = new Map<string, TabDoc[]>()
  for (const doc of docs) {
    const name = doc.title.toLocaleLowerCase()
    const same = byName.get(name)
    if (same === undefined) byName.set(name, [doc])
    else same.push(doc)
  }
  const out = new Map<string, TabTitle>()
  for (const group of byName.values()) {
    const distinct = new Set(group.map((doc) => doc.id))
    if (distinct.size < 2) {
      for (const doc of group) out.set(doc.id, { title: doc.title, folder: null })
      continue
    }
    const deepest = Math.max(...group.map((doc) => doc.path.length))
    let depth = 1
    const suffix = (doc: TabDoc, count: number) => pathLabel(doc.path.slice(-count))
    while (
      depth < deepest &&
      new Set(group.map((doc) => suffix(doc, depth))).size < distinct.size
    ) {
      depth++
    }
    for (const doc of group) {
      const folder = suffix(doc, depth)
      out.set(doc.id, { title: doc.title, folder: folder === "" ? "/" : folder })
    }
  }
  return out
}
