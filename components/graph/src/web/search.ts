/**
 * A graph page's address: its filters, the layout it shows, whether it is drawn or listed, and
 * the search, so a link or a reload shows the same graph. `graphParams` turns it into the graph
 * route's query.
 */
import type { GraphParams } from "./api.ts"

/** The "changed in the last … days" choices. */
export const DAY_CHOICES = [7, 30, 90, 365] as const

/** Nodes a graph shows unless the person asks for more, and the most they may ask for. */
export const DEFAULT_LIMIT = 2000
export const MAX_LIMIT = 5000

export interface GraphSearch {
  /** Node types drawn; `undefined` for the person's defaults. */
  readonly types?: ReadonlyArray<string> | undefined
  readonly tag?: string | undefined
  /** Only what is inside this folder, at any depth. */
  readonly folder?: string | undefined
  /** Changed in the last this many days. */
  readonly days?: number | undefined
  /** A range of days from an older address (`YYYY-MM-DD`), when `days` is not given. */
  readonly from?: string | undefined
  readonly to?: string | undefined
  readonly limit: number
  readonly layout?: string | undefined
  readonly view: "graph" | "list"
  /** The search that finds a node. */
  readonly q: string
}

export const searchText = (value: string | null): string | undefined =>
  value !== null && value.trim() !== "" ? value.trim() : undefined

/** A `YYYY-MM-DD` day, or `undefined`. */
export const searchDay = (value: string | null): string | undefined => {
  const parsed = searchText(value)
  return parsed !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(parsed) ? parsed : undefined
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** An id, or `undefined` for anything else (the server would refuse it). */
export const searchId = (value: string | null): string | undefined => {
  const parsed = searchText(value)
  return parsed !== undefined && UUID.test(parsed) ? parsed : undefined
}

export const parseGraphSearch = (search: URLSearchParams): GraphSearch => {
  const types = search.get("types")
  const days = Number(search.get("days"))
  const limit = Number(search.get("limit"))
  return {
    // `types=` with nothing after it is a choice too: nothing drawn.
    types: types === null ? undefined : types.split(",").filter((type) => type !== ""),
    tag: searchText(search.get("tag"))?.replace(/^#/, ""),
    folder: searchId(search.get("folder")),
    days: (DAY_CHOICES as ReadonlyArray<number>).includes(days) ? days : undefined,
    from: searchDay(search.get("from")),
    to: searchDay(search.get("to")),
    limit: limit > DEFAULT_LIMIT && limit <= MAX_LIMIT ? Math.round(limit) : DEFAULT_LIMIT,
    layout: searchId(search.get("layout")),
    view: search.get("view") === "list" ? "list" : "graph",
    q: search.get("q") ?? "",
  }
}

/** `search` with `patch` applied; `undefined` (or the default) drops a key. */
export const writeGraphSearch = (
  search: URLSearchParams,
  patch: Partial<Readonly<Record<keyof GraphSearch, unknown>>>,
): URLSearchParams => {
  const next = new URLSearchParams(search)
  for (const [key, value] of Object.entries(patch)) {
    const text = Array.isArray(value) ? value.join(",") : value === undefined ? "" : String(value)
    const isDefault =
      value === undefined ||
      (key === "limit" && value === DEFAULT_LIMIT) ||
      (key === "view" && value === "graph") ||
      (key !== "types" && text === "")
    if (isDefault) next.delete(key)
    else next.set(key, text)
  }
  // A chosen number of days replaces an older range.
  if (patch.days !== undefined) {
    next.delete("from")
    next.delete("to")
  }
  return next
}

const isoDay = (date: Date) => date.toISOString().slice(0, 10)

/** The graph route's query for `search`, in a project or the workspace, on `today`. */
export const graphParams = (
  search: GraphSearch,
  projectId: string | null,
  today: Date,
): GraphParams => {
  const from =
    search.days === undefined
      ? search.from
      : isoDay(new Date(today.getTime() - (search.days - 1) * 86_400_000))
  return {
    projectId: projectId ?? undefined,
    types: search.types?.join(","),
    tag: search.tag,
    folder: search.folder,
    from,
    to: search.days === undefined ? search.to : undefined,
    limit: search.limit === DEFAULT_LIMIT ? undefined : String(search.limit),
  }
}

/** The filters a saved layout keeps (the server's `FILTER_KEYS` that a page uses). */
export const layoutFilters = (params: GraphParams): Readonly<Record<string, string>> => {
  const kept: Record<string, string> = {}
  for (const key of ["types", "tag", "folder", "from", "to"]) {
    const value = params[key]
    if (value !== undefined && value !== "") kept[key] = value
  }
  return kept
}

/** The address of a saved layout's filters, keeping the view and the search. */
export const searchOfLayout = (
  search: URLSearchParams,
  layoutId: string,
  filters: Readonly<Record<string, string>>,
): URLSearchParams => {
  const next = new URLSearchParams()
  for (const key of ["view", "q", "limit"]) {
    const value = search.get(key)
    if (value !== null) next.set(key, value)
  }
  for (const [key, value] of Object.entries(filters)) next.set(key, value)
  next.set("layout", layoutId)
  return next
}
