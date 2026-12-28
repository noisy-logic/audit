/** Messages between the graph view and its layout worker. Nodes are numbered 0…count-1. */

export interface LayoutRequest {
  readonly type: "start"
  /** Echoed in every tick, so the view ignores ticks of a graph it no longer shows. */
  readonly run: number
  readonly count: number
  /** Starting `x, y` per node. */
  readonly positions: Float32Array
  /** Edges as `source, target` index pairs. */
  readonly edges: Int32Array
  /** 1 for a node that keeps its place (pinned, or placed by a saved layout). */
  readonly fixed: Uint8Array
  readonly iterations: number
}

/** Ends the run (`stop`), or holds and continues it between batches (`pause`, `resume`). */
export interface LayoutControl {
  readonly type: "stop" | "pause" | "resume"
}

/**
 * A node dragged to `x, y` stays there; its neighbours settle around it for `iterations` more
 * (none when the person asked for less motion).
 */
export interface LayoutPin {
  readonly type: "pin"
  readonly index: number
  readonly x: number
  readonly y: number
  readonly iterations: number
}

export type LayoutMessage = LayoutRequest | LayoutControl | LayoutPin

export interface LayoutTick {
  readonly run: number
  readonly positions: Float32Array
  readonly done: boolean
  /** How long the batch took, in milliseconds. */
  readonly ms: number
}

/** ForceAtlas2 iterations for a graph of `count` nodes: fewer for large graphs, which settle slower per step. */
export const layoutIterations = (count: number) => (count <= 500 ? 400 : count <= 2000 ? 250 : 150)

/** Iterations after a node is pinned, so its neighbours follow it. */
export const PIN_ITERATIONS = 60

/** Two numbers in 0…1 from a node's id (FNV-1a, then a second round). */
const hashed = (id: string): readonly [number, number] => {
  let first = 0x811c9dc5
  for (let at = 0; at < id.length; at++) first = Math.imul(first ^ id.charCodeAt(at), 0x01000193)
  let second = Math.imul(first ^ 0x9e3779b9, 0x01000193)
  second = Math.imul(second ^ (second >>> 15), 0x2c1b3c6d)
  return [(first >>> 0) / 0x1_0000_0000, ((second ^ (second >>> 13)) >>> 0) / 0x1_0000_0000]
}

/**
 * Starting positions spread over a disc, each taken from the node's id: the same nodes start in
 * the same places whatever order the answer lists them in, so a graph settles the same way on
 * every visit.
 */
export const seedPositions = (ids: ReadonlyArray<string>): Float32Array => {
  const positions = new Float32Array(ids.length * 2)
  const span = 10 * Math.sqrt(ids.length + 1)
  ids.forEach((id, index) => {
    const [radius, turn] = hashed(id)
    positions[index * 2] = span * Math.sqrt(radius) * Math.cos(turn * 2 * Math.PI)
    positions[index * 2 + 1] = span * Math.sqrt(radius) * Math.sin(turn * 2 * Math.PI)
  })
  return positions
}

/**
 * ForceAtlas2's settings for `count` nodes. The gravity is weak, so groups with few links between
 * them (a project's folders, several projects) stand apart, as in Obsidian's graph, and grows with
 * distance, so what links to nothing rings the rest instead of drifting off. Measured on projects
 * of folders with 5% of links across projects: groups apart by a silhouette of 0.35–0.48 where
 * the former strong pull (gravity 1) gave 0.12–0.37, the groups still filling three quarters of
 * the view. Weaker gravity parts them more but leaves them small inside the ring; dissuading hubs
 * (people mentioned everywhere) parted them no better.
 */
export const layoutSettings = (count: number) => ({
  linLogMode: false,
  outboundAttractionDistribution: false,
  adjustSizes: false,
  edgeWeightInfluence: 1,
  scalingRatio: 10,
  strongGravityMode: true,
  gravity: 0.05,
  slowDown: 1 + Math.log(Math.max(count, 1)),
  barnesHutOptimize: count > 2000,
  barnesHutTheta: 0.5,
})

/** Values per node and per edge in ForceAtlas2's matrices. */
const PPN = 10
const PPE = 3

/**
 * ForceAtlas2's node and edge matrices: each node's place, its mass (one more than its links) and
 * whether it is fixed; each link once, both ways being one, loops left out.
 */
export const layoutMatrices = (request: Omit<LayoutRequest, "type" | "run" | "iterations">) => {
  const nodes = new Float32Array(request.count * PPN)
  for (let index = 0; index < request.count; index++) {
    const at = index * PPN
    nodes[at] = request.positions[index * 2] ?? 0
    nodes[at + 1] = request.positions[index * 2 + 1] ?? 0
    nodes[at + 6] = 1
    nodes[at + 7] = 1
    nodes[at + 8] = 1
    nodes[at + 9] = request.fixed[index] ?? 0
  }
  const seen = new Set<number>()
  const pairs: number[] = []
  for (let index = 0; index + 1 < request.edges.length; index += 2) {
    const a = request.edges[index] ?? 0
    const b = request.edges[index + 1] ?? 0
    if (a === b) continue
    const key = Math.min(a, b) * request.count + Math.max(a, b)
    if (seen.has(key)) continue
    seen.add(key)
    pairs.push(a, b)
  }
  const edges = new Float32Array((pairs.length / 2) * PPE)
  for (let pair = 0; pair < pairs.length / 2; pair++) {
    const source = pairs[pair * 2] ?? 0
    const target = pairs[pair * 2 + 1] ?? 0
    edges[pair * PPE] = source * PPN
    edges[pair * PPE + 1] = target * PPN
    edges[pair * PPE + 2] = 1
    nodes[source * PPN + 6] = (nodes[source * PPN + 6] ?? 1) + 1
    nodes[target * PPN + 6] = (nodes[target * PPN + 6] ?? 1) + 1
  }
  return { nodes, edges }
}

/** Places a node at `x, y` and fixes it there. */
export const pinNode = (nodes: Float32Array, index: number, x: number, y: number) => {
  nodes[index * PPN] = x
  nodes[index * PPN + 1] = y
  nodes[index * PPN + 9] = 1
}

/** The `x, y` of every node of `nodes`. */
export const positionsOf = (nodes: Float32Array): Float32Array => {
  const count = nodes.length / PPN
  const positions = new Float32Array(count * 2)
  for (let index = 0; index < count; index++) {
    positions[index * 2] = nodes[index * PPN] ?? 0
    positions[index * 2 + 1] = nodes[index * PPN + 1] ?? 0
  }
  return positions
}
