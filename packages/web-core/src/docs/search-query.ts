import type { DocNode } from "@audit/domain/docs/schema"
import type { DocId } from "@audit/domain/ids"
import { ancestorIds } from "./tree.ts"

/**
 * A search typed in the search view, split the way our search can answer it: the words and
 * `tag:` terms go to the server; `file:` (the title) and `path:` (a folder above the doc) are
 * applied to its answers here. Values may be quoted (`path:"Weekly notes"`).
 */
export interface DocSearchQuery {
  readonly words: string
  readonly file: ReadonlyArray<string>
  readonly path: ReadonlyArray<string>
}

const TERM = /(file|path):(?:"([^"]*)"|(\S+))/gi

export const parseDocSearch = (input: string): DocSearchQuery => {
  const file: string[] = []
  const path: string[] = []
  const words = input
    .replace(
      TERM,
      (_match, operator: string, quoted: string | undefined, bare: string | undefined) => {
        const value = (quoted ?? bare ?? "").trim().toLowerCase()
        if (value !== "") (operator.toLowerCase() === "file" ? file : path).push(value)
        return " "
      },
    )
    .replace(/\s+/g, " ")
    .trim()
  return { words, file, path }
}

/** Whether a doc titled `title` (with `id`, among `docs`) passes the `file:` and `path:` terms. */
export const matchesDocSearch = (
  query: DocSearchQuery,
  id: DocId,
  title: string,
  docs: ReadonlyArray<DocNode>,
): boolean => {
  const lower = title.toLowerCase()
  if (!query.file.every((term) => lower.includes(term))) return false
  if (query.path.length === 0) return true
  const byId = new Map(docs.map((doc) => [doc.id as string, doc.title.toLowerCase()]))
  const folders = ancestorIds(docs, id).map((above) => byId.get(above) ?? "")
  return query.path.every((term) => folders.some((folder) => folder.includes(term)))
}
