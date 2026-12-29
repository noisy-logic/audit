import type { EntityId } from "@audit/domain/ids"
import type { SearchQuery } from "@audit/domain/search/schema"
import type { QueryClient } from "@tanstack/query-core"
import { callApi } from "./api.ts"
import { queryOptions } from "./query.ts"

/** Cache keys for search; kept apart from `keys` so search stays a self-contained module. */
export const searchKeys = {
  all: ["search"] as const,
  results: (query: SearchQuery) => ["search", "results", query] as const,
  quick: (q: string) => ["search", "quick", q] as const,
  docs: (q: string) => ["search", "docs", q] as const,
}

/** Delay before a view counts as "opened"; quick open/close passes do not record a recent item. */
export const RECENT_DEBOUNCE_MS = 1500

/** Full-text results for one filter set. The page owns cursor paging. */
export const searchResultsQuery = (query: SearchQuery) =>
  queryOptions({
    queryKey: searchKeys.results(query),
    queryFn: () => callApi((api) => api.search.search({ query })),
  })

/** Palette and mention picker lookups; an empty `q` returns the caller's recent items. */
export const quickFindQuery = (q: string) =>
  queryOptions({
    queryKey: searchKeys.quick(q),
    queryFn: ({ signal }) => callApi((api) => api.search.quick({ query: { q } }), signal),
    staleTime: 15_000,
  })

/** Quick switcher candidates: docs whose title, an alias or a heading matches `q`. */
export const docSwitchQuery = (q: string) =>
  queryOptions({
    queryKey: searchKeys.docs(q),
    queryFn: () => callApi((api) => api.search.docs({ query: { q } })),
    staleTime: 15_000,
  })

/**
 * Records an item as recently opened once its view has stayed open for a short debounce; call the
 * returned function when the view closes. The answer is the new recent list (home, the sidebar,
 * the empty palette), so the item is there on the next page without reading it again. Failures
 * are ignored: recents are a convenience, never a reason to block the view.
 */
export const recordRecentLater = (queryClient: QueryClient, entityId: EntityId): (() => void) => {
  const timer = window.setTimeout(() => {
    void callApi((api) => api.search.recordRecent({ payload: { entityId } }))
      .then((recent) => queryClient.setQueryData(searchKeys.quick(""), recent))
      .catch(() => {})
  }, RECENT_DEBOUNCE_MS)
  return () => window.clearTimeout(timer)
}

/** Decodes the five entities the server escapes; the snippet keeps only `<mark>` as markup. */
const decodeEntities = (text: string): string =>
  text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&")

export interface SnippetPart {
  readonly text: string
  readonly mark: boolean
}

/**
 * Splits a server snippet into text and highlight parts. The server escapes all text, so the only
 * tags present are `<mark>`; the parts are safe to render as text nodes.
 */
export const snippetParts = (snippet: string): ReadonlyArray<SnippetPart> => {
  const parts: SnippetPart[] = []
  let marked = false
  for (const piece of snippet.split(/(<\/?mark>)/)) {
    if (piece === "<mark>") marked = true
    else if (piece === "</mark>") marked = false
    else if (piece !== "") parts.push({ text: decodeEntities(piece), mark: marked })
  }
  return parts
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/**
 * A result's title and excerpt as they are shown. An excerpt that only repeats the title is left
 * out, and the words found are marked in the title instead.
 */
export const hitTexts = (
  title: string,
  snippet: string,
): { readonly title: ReadonlyArray<SnippetPart>; readonly excerpt: ReadonlyArray<SnippetPart> } => {
  const parts = snippetParts(snippet)
  const text = parts.map((part) => part.text).join("")
  if (!title.includes(text.trim())) return { title: [{ text: title, mark: false }], excerpt: parts }
  const words = parts.flatMap((part) => (part.mark ? [escapeRegExp(part.text)] : []))
  if (words.length === 0) return { title: [{ text: title, mark: false }], excerpt: [] }
  const marked = title
    .split(new RegExp(`(${words.join("|")})`))
    .map((piece, index) => ({ text: piece, mark: index % 2 === 1 }))
  return { title: marked.filter((part) => part.text !== ""), excerpt: [] }
}
