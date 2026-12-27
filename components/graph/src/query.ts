/**
 * A graph's address as the person asks for it (`GET /graph?…`, a layout's filters), checked, with
 * what their settings choose when it names nothing.
 */
import { GRAPH_DEFAULT_NODES, GRAPH_MAX_NODES, type GraphQuery } from "./graph.ts"
import { invalid, isUuid } from "./http.ts"

/** The filters a layout keeps: the graph's address without its project and cap. */
export const FILTER_KEYS = ["root", "depth", "types", "tag", "folder", "from", "to"] as const

/** What a person's settings choose for a graph that names no depth or types. */
export interface GraphDefaults {
  readonly depth: number
  /** The node types shown when the address names none. */
  readonly types: ReadonlyArray<string>
}

const DAY = /^\d{4}-\d{2}-\d{2}$/

const day = (field: string, value: string | null, next = false) => {
  if (value === null) return undefined
  const date = new Date(`${value}T00:00:00.000Z`)
  if (!DAY.test(value) || Number.isNaN(date.getTime())) throw invalid(field, "is not a day")
  if (next) date.setUTCDate(date.getUTCDate() + 1)
  return date
}

const id = (field: string, value: string | null) => {
  if (value === null) return undefined
  if (!isUuid(value)) throw invalid(field, "is not an id")
  return value
}

/**
 * `root` (a neighbourhood, `depth` 1 or 2) or the graph of `projectId` or the workspace; `types` a
 * comma-separated list of node types; `tag` keeps items carrying the tag or a sub-tag, `folder`
 * what is inside that folder at any depth, `from`/`to` items changed in those days (inclusive,
 * UTC); `limit` caps the nodes.
 */
export const parseGraphQuery = (params: URLSearchParams, defaults: GraphDefaults): GraphQuery => {
  const depthParam = params.get("depth")
  const depth = depthParam === null ? defaults.depth : Number(depthParam)
  if (depth !== 1 && depth !== 2) throw invalid("depth", "is 1 or 2")
  const typesParam = params.get("types")?.trim() ?? ""
  if (typesParam.length > 200) throw invalid("types", "is at most 200 characters")
  const types =
    typesParam === ""
      ? defaults.types
      : [...new Set(typesParam.split(",").map((type) => type.trim()))]
  const tag = params.get("tag")?.trim().replace(/^#/, "").toLowerCase() ?? ""
  if (tag.length > 200) throw invalid("tag", "is at most 200 characters")
  const limitParam = params.get("limit")
  const limit = limitParam === null ? GRAPH_DEFAULT_NODES : Number(limitParam)
  if (!Number.isInteger(limit) || limit < 1 || limit > GRAPH_MAX_NODES) {
    throw invalid("limit", `is 1 to ${GRAPH_MAX_NODES}`)
  }
  const root = id("root", params.get("root"))
  const projectId = id("projectId", params.get("projectId"))
  const folder = id("folder", params.get("folder"))
  const from = day("from", params.get("from"))
  const until = day("to", params.get("to"), true)
  return {
    depth,
    types,
    limit,
    ...(root === undefined ? {} : { root }),
    ...(projectId === undefined ? {} : { projectId }),
    ...(folder === undefined ? {} : { folder }),
    ...(tag === "" ? {} : { tag }),
    ...(from === undefined ? {} : { from }),
    ...(until === undefined ? {} : { until }),
  }
}
