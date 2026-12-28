/**
 * The graph: items as nodes, references and tags as edges, cut to what the person may read, read
 * through core's public API only.
 *
 * Items they may not read are left out (never blank), and edges to them are dropped; no count,
 * cap or error tells them apart from items that do not exist. A neighbourhood only walks through
 * readable items, so a hidden doc never connects two readable ones. Tags are not items: a tag node
 * exists only because a readable item carries it.
 */
import type { ItemDescription, ItemReferencePage, ServerHost } from "@audit/component-sdk/server"
import { HttpError, notFound } from "./http.ts"

/** Most nodes one answer holds; more are cut and the answer says `truncated`. */
export const GRAPH_MAX_NODES = 5000
export const GRAPH_DEFAULT_NODES = 2000

/** Core's item types a graph may show; components add their linkable items (an event). */
const CORE_NODE_TYPES = ["doc", "task", "user", "channel", "file", "folder"]
/** Core's types a workspace's or project's graph starts from; the others join when linked. */
const CORE_SCOPE_TYPES = ["doc", "task"]

/** References read per page, the most a page holds. */
const REFERENCE_PAGE = 50_000

export interface GraphQuery {
  readonly root?: string
  readonly depth: number
  /** Node types, `tag` among them; core's names and components' (`<id>:<name>`, or bare). */
  readonly types: ReadonlyArray<string>
  readonly projectId?: string
  readonly tag?: string
  readonly folder?: string
  readonly from?: Date
  /** Exclusive. */
  readonly until?: Date
  readonly limit: number
}

/**
 * A node the person may read. An item's node says where it opens (`href`), its project and, for a
 * dated item (an event), when it takes place; a tag's node has the id `tag:<path>` and the path as
 * title. `depth` is the distance from the root in a neighbourhood.
 */
export interface GraphNode {
  readonly id: string
  readonly type: string
  readonly title: string
  readonly href?: string | null
  readonly projectId?: string | null
  readonly startsAt?: string
  readonly depth?: number
}

/** A link between two listed nodes: a reference kind (`wikilink`, `mention`, …) or `tag`. */
export interface GraphEdge {
  readonly source: string
  readonly target: string
  readonly kind: string
}

export interface Graph {
  readonly nodes: ReadonlyArray<GraphNode>
  readonly edges: ReadonlyArray<GraphEdge>
  /** More nodes matched than the limit allowed. */
  readonly truncated: boolean
  /**
   * A cut workspace's or project's graph: how many items its filters matched, counted up to
   * `MATCH_COUNT_CAP` (`exact` false beyond it).
   */
  readonly matched?: { readonly count: number; readonly exact: boolean }
}

/** Items counted for "2,000 of N" before the count stops. */
export const MATCH_COUNT_CAP = 50_000

/** The node types a graph knows now: `all` it may show, `scope` a project's graph starts from. */
export interface NodeTypes {
  readonly all: ReadonlyArray<string>
  readonly scope: ReadonlyArray<string>
}

/** The node types a graph knows now: core's and the linkable items of the components that run. */
export const nodeTypes = async (host: ServerHost): Promise<NodeTypes> => {
  const components = (await host.items.types())
    .filter((type) => type.componentId !== null && type.linkable && !type.container)
    .map((type) => type.type)
  return {
    all: [...CORE_NODE_TYPES, ...components, "tag"],
    scope: [...CORE_SCOPE_TYPES, ...components],
  }
}

const tagNodeId = (path: string) => `tag:${path}`

const nodeOf = (item: ItemDescription, depth?: number): GraphNode => ({
  id: item.id,
  type: item.type,
  title: item.title,
  href: item.href,
  projectId: item.projectId,
  ...(item.startsAt === null ? {} : { startsAt: item.startsAt.toISOString() }),
  ...(depth === undefined ? {} : { depth }),
})

/** The nodes of one answer, in insertion order, capped at `limit`. */
class NodeSet {
  readonly nodes = new Map<string, GraphNode>()
  truncated = false
  constructor(private readonly limit: number) {}

  /** Adds the node unless it is there already; false (and `truncated`) once the cap is reached. */
  add(node: GraphNode): boolean {
    if (this.nodes.has(node.id)) return false
    if (this.nodes.size >= this.limit) {
      this.truncated = true
      return false
    }
    this.nodes.set(node.id, node)
    return true
  }

  addTag(path: string, depth?: number) {
    return this.add({
      id: tagNodeId(path),
      type: "tag",
      title: path,
      ...(depth === undefined ? {} : { depth }),
    })
  }

  itemIds() {
    return [...this.nodes.values()].filter((node) => node.type !== "tag").map((node) => node.id)
  }
}

const byTitle = (a: ItemDescription, b: ItemDescription) =>
  a.title.localeCompare(b.title) || a.id.localeCompare(b.id)

/** Every reference from or to `ids` both of whose ends the person may read, page by page. */
const referencesOf = async (host: ServerHost, userId: string, ids: ReadonlyArray<string>) => {
  const found: Array<{ sourceId: string; targetId: string; kind: string }> = []
  for (let start = 0; start < ids.length; start += GRAPH_MAX_NODES) {
    const itemIds = ids.slice(start, start + GRAPH_MAX_NODES)
    let after: string | null = null
    do {
      const page: ItemReferencePage = await host.references.page(userId, {
        itemIds,
        after,
        limit: REFERENCE_PAGE,
      })
      found.push(...page.references)
      after = page.next
    } while (after !== null)
  }
  return found
}

/** Tags of `ids` the person may read, as paths. */
const tagPaths = async (host: ServerHost, userId: string, ids: ReadonlyArray<string>) => {
  const paths = new Set<string>()
  for (let start = 0; start < ids.length; start += GRAPH_MAX_NODES) {
    const tags = await host.tags.of(userId, ids.slice(start, start + GRAPH_MAX_NODES))
    for (const list of Object.values(tags)) for (const path of list) paths.add(path)
  }
  return paths
}

/**
 * Every reference and tag edge between two listed nodes, once per kind and direction. The nodes
 * are at most `GRAPH_MAX_NODES`, so the links among them are one question, however many pages
 * its answer takes; each comes once.
 */
const edgesAmong = async (host: ServerHost, userId: string, set: NodeSet, withTags: boolean) => {
  const ids = set.itemIds()
  const edges: Array<GraphEdge> = []
  if (ids.length === 0) return edges
  const links = async () => {
    let after: string | null = null
    do {
      const page: ItemReferencePage = await host.references.page(userId, {
        itemIds: ids,
        among: true,
        after,
        limit: REFERENCE_PAGE,
      })
      for (const row of page.references) {
        if (row.sourceId !== row.targetId) {
          edges.push({ source: row.sourceId, target: row.targetId, kind: row.kind })
        }
      }
      after = page.next
    } while (after !== null)
  }
  const none: Readonly<Record<string, ReadonlyArray<string>>> = {}
  const [, tags] = await Promise.all([links(), withTags ? host.tags.of(userId, ids) : none])
  for (const [itemId, paths] of Object.entries(tags)) {
    for (const path of paths) {
      const target = tagNodeId(path)
      if (set.nodes.has(target)) edges.push({ source: itemId, target, kind: "tag" })
    }
  }
  return edges
}

/** The root and what lies within `depth` links of it, walking readable items only. */
const neighbourhood = async (
  host: ServerHost,
  userId: string,
  rootId: string,
  depth: number,
  types: ReadonlyArray<string>,
  limit: number,
) => {
  const [root] = await host.items.describe(userId, [rootId])
  if (root === undefined) throw notFound()
  const itemTypes = new Set(types.filter((type) => type !== "tag"))
  const withTags = types.includes("tag")
  const set = new NodeSet(limit)
  set.add(nodeOf(root, 0))
  let items: ReadonlyArray<string> = [root.id]
  let tags: ReadonlyArray<string> = []
  for (let level = 1; level <= depth && !set.truncated; level++) {
    const nextItems: Array<string> = []
    const nextTags: Array<string> = []
    const neighbourIds = new Set<string>()
    // The level's links, the items its tags carry and its items' tags, asked at once.
    const [references, tagged, paths] = await Promise.all([
      items.length > 0 ? referencesOf(host, userId, items) : [],
      withTags && tags.length > 0 ? host.tags.items(userId, tags, limit) : [],
      withTags && items.length > 0 ? tagPaths(host, userId, items) : new Set<string>(),
    ])
    for (const reference of references) {
      for (const id of [reference.sourceId, reference.targetId]) {
        if (!set.nodes.has(id)) neighbourIds.add(id)
      }
    }
    for (const row of tagged) {
      if (!set.nodes.has(row.itemId)) neighbourIds.add(row.itemId)
    }
    const neighbours = await describeAll(host, userId, [...neighbourIds])
    for (const item of neighbours.toSorted(byTitle)) {
      if (itemTypes.has(item.type) && set.add(nodeOf(item, level))) nextItems.push(item.id)
    }
    for (const path of [...paths].toSorted()) {
      if (set.addTag(path, level)) nextTags.push(path)
    }
    items = nextItems
    tags = nextTags
  }
  return set
}

/** `host.items.describe` over any number of ids. */
const describeAll = async (host: ServerHost, userId: string, ids: ReadonlyArray<string>) => {
  const found: Array<ItemDescription> = []
  for (let start = 0; start < ids.length; start += GRAPH_MAX_NODES) {
    found.push(...(await host.items.describe(userId, ids.slice(start, start + GRAPH_MAX_NODES))))
  }
  return found
}

/**
 * The items of the scope types in a project or the workspace, matching the filters, then the
 * people, channels, files and other items they link to, then their tags.
 */
const workspaceGraph = async (
  host: ServerHost,
  userId: string,
  query: GraphQuery,
  scopable: ReadonlyArray<string>,
) => {
  // A project or folder the person may not read answers exactly like a missing one.
  for (const [id, type] of [
    [query.projectId, "project"],
    [query.folder, "folder"],
  ] as const) {
    if (id === undefined) continue
    const item = await host.items.get(userId, id)
    if (item === null || item.type !== type) throw notFound()
  }
  const scopeTypes = scopable.filter((type) => query.types.includes(type))
  const satelliteTypes = new Set(
    query.types.filter((type) => type !== "tag" && !scopable.includes(type)),
  )
  const withTags = query.types.includes("tag")
  const set = new NodeSet(query.limit)
  let matched: Graph["matched"]
  if (scopeTypes.length > 0) {
    const filter = {
      types: scopeTypes,
      ...(query.projectId === undefined ? {} : { projectId: query.projectId }),
      ...(query.folder === undefined ? {} : { under: query.folder }),
      ...(query.tag === undefined ? {} : { tag: query.tag }),
      ...(query.from === undefined ? {} : { updatedFrom: query.from }),
      ...(query.until === undefined ? {} : { updatedTo: query.until }),
    }
    const { items, next } = await host.items.list(userId, { ...filter, limit: query.limit })
    for (const item of items) set.add(nodeOf(item))
    // More matched than the cap: the next pages hold them, counted so the page can say how many.
    if (next !== null) {
      set.truncated = true
      let count = items.length
      let after: string | null = next
      while (after !== null && count < MATCH_COUNT_CAP) {
        const page = await host.items.list(userId, { ...filter, after, limit: GRAPH_MAX_NODES })
        count += page.items.length
        after = page.next
      }
      matched = { count: Math.min(count, MATCH_COUNT_CAP), exact: after === null }
    }
  }
  const scopedIds = set.itemIds()
  if (scopedIds.length > 0 && satelliteTypes.size > 0) {
    const linked = new Set<string>()
    for (const reference of await referencesOf(host, userId, scopedIds)) {
      for (const id of [reference.sourceId, reference.targetId]) {
        if (!set.nodes.has(id)) linked.add(id)
      }
    }
    const items = await describeAll(host, userId, [...linked])
    for (const item of items.toSorted(byTitle)) {
      if (satelliteTypes.has(item.type)) set.add(nodeOf(item))
    }
  }
  if (withTags && scopedIds.length > 0) {
    for (const path of [...(await tagPaths(host, userId, scopedIds))].toSorted()) set.addTag(path)
  }
  return { set, matched }
}

/** Checks `types` against the node types known now. */
export const checkTypes = (types: ReadonlyArray<string>, known: ReadonlyArray<string>) => {
  const unknown = types.find((type) => !known.includes(type))
  if (unknown !== undefined) {
    throw new HttpError(400, "invalid", `unknown node type: ${unknown}`, "types")
  }
}

/**
 * With `root`, the neighbourhood around it; without, the graph of a project or the workspace,
 * with its filters, among the node types `known` now. At most `limit` nodes; `truncated` says
 * more matched.
 */
export const readGraph = async (
  host: ServerHost,
  userId: string,
  query: GraphQuery,
  known: NodeTypes,
): Promise<Graph> => {
  checkTypes(query.types, known.all)
  const { set, matched } =
    query.root === undefined
      ? await workspaceGraph(host, userId, query, known.scope)
      : {
          set: await neighbourhood(host, userId, query.root, query.depth, query.types, query.limit),
          matched: undefined,
        }
  const edges = await edgesAmong(host, userId, set, query.types.includes("tag"))
  return {
    nodes: [...set.nodes.values()],
    edges,
    truncated: set.truncated,
    ...(matched === undefined ? {} : { matched }),
  }
}

/** Folders the person may read, in a project or the workspace, for the folder filter. */
export const readFolders = async (host: ServerHost, userId: string, projectId?: string) => {
  const { items } = await host.items.list(userId, {
    types: ["folder"],
    ...(projectId === undefined ? {} : { projectId }),
    limit: 1000,
  })
  return items
    .map((item) => ({ id: item.id, title: item.title }))
    .toSorted((a, b) => a.title.localeCompare(b.title))
}
