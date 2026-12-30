/**
 * What the graph's views read from an answer of the graph route: links per node, each node's
 * neighbours, the types and their counts, the order of the list and of the search's matches, and
 * where a node opens. Plain functions over plain data, shared by the canvas, the list and the
 * legend.
 */
import type { Graph, GraphNode } from "../graph.ts"

/** Core's types in the order the legend lists them; components' items come after, as items. */
export const TYPE_ORDER = ["doc", "task", "event", "user", "channel", "folder", "file", "tag"]

/** Links per node id. */
export const nodeDegrees = (data: Graph): ReadonlyMap<string, number> => {
  const counts = new Map<string, number>()
  for (const edge of data.edges) {
    counts.set(edge.source, (counts.get(edge.source) ?? 0) + 1)
    counts.set(edge.target, (counts.get(edge.target) ?? 0) + 1)
  }
  return counts
}

/** Each node's neighbours, either way along a link, once each. */
export const neighbourIds = (data: Graph): ReadonlyMap<string, ReadonlySet<string>> => {
  const near = new Map<string, Set<string>>()
  const add = (from: string, to: string) => {
    let set = near.get(from)
    if (set === undefined) {
      set = new Set()
      near.set(from, set)
    }
    set.add(to)
  }
  for (const edge of data.edges) {
    if (edge.source === edge.target) continue
    add(edge.source, edge.target)
    add(edge.target, edge.source)
  }
  return near
}

/** `data` without its nodes that link to no other node. */
export const linkedOnly = (data: Graph): Graph => {
  const linked = new Set<string>()
  for (const edge of data.edges) {
    if (edge.source === edge.target) continue
    linked.add(edge.source)
    linked.add(edge.target)
  }
  return {
    ...data,
    nodes: data.nodes.filter((node) => linked.has(node.id)),
    // A link of a node to itself goes with the node.
    edges: data.edges.filter((edge) => linked.has(edge.source)),
  }
}

/** The legend's order of `types`: core's first, as `TYPE_ORDER` lists them, then the rest by name. */
export const orderTypes = (types: Iterable<string>): ReadonlyArray<string> =>
  [...new Set(types)].toSorted((a, b) => {
    const ai = TYPE_ORDER.indexOf(a)
    const bi = TYPE_ORDER.indexOf(b)
    if (ai !== -1 || bi !== -1) return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi)
    return a.localeCompare(b)
  })

/** Nodes per type. */
export const typeCounts = (data: Graph): ReadonlyMap<string, number> => {
  const counts = new Map<string, number>()
  for (const node of data.nodes) counts.set(node.type, (counts.get(node.type) ?? 0) + 1)
  return counts
}

/** Nodes with the most links first, then by title: the order of the list and of Home. */
export const rankNodes = (
  data: Graph,
  degree: ReadonlyMap<string, number>,
): ReadonlyArray<GraphNode> =>
  data.nodes.toSorted(
    (a, b) =>
      (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0) ||
      a.title.localeCompare(b.title) ||
      a.id.localeCompare(b.id),
  )

/** Lower case without accents, so "cafe" finds "Café". */
export const foldText = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase()

/**
 * The nodes whose title holds `query`, those starting with it first, each group in `ranked`'s
 * order (most linked first).
 */
export const findNodes = (
  ranked: ReadonlyArray<GraphNode>,
  query: string,
): ReadonlyArray<GraphNode> => {
  const wanted = foldText(query.trim())
  if (wanted === "") return []
  const starting: GraphNode[] = []
  const containing: GraphNode[] = []
  for (const node of ranked) {
    const title = foldText(node.title)
    if (title.startsWith(wanted)) starting.push(node)
    else if (title.includes(wanted)) containing.push(node)
  }
  return [...starting, ...containing]
}

/** Where a node opens: an item at its page, a tag at the tags page; `null` without a page. */
export const nodeHref = (node: GraphNode): string | null =>
  node.type === "tag"
    ? `/tags?tag=${encodeURIComponent(node.title)}`
    : node.href === undefined || node.href === null || node.href === ""
      ? null
      : node.href
