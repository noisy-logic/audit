/**
 * The WebGL graph: Sigma over a Graphology graph, laid out by ForceAtlas2 in a web worker. Import
 * it lazily, so Sigma, Graphology and the layout stay out of the app shell. The interface owns the
 * element, its role and labels, the node menu and the live region; this draws, hovers, lays out
 * and moves the keyboard focus.
 *
 * Keyboard (`keyDown`): arrow keys move to the nearest node in that direction, Home goes back to
 * the root, Enter opens the focused node, + and - zoom, 0 resets the view and Escape clears the
 * focus.
 */
import Graph from "graphology"
import type { Attributes } from "graphology-types"
import { DEFAULT_STYLES, Sigma } from "sigma"
import type { Graph as GraphData, GraphNode } from "../graph.ts"
import type { GraphWords } from "./i18n.ts"
import { LayoutGate, STILL_AFTER_MS } from "./layout-gate.ts"
import {
  type LayoutControl,
  type LayoutTick,
  layoutIterations,
  seedPositions,
  startLayoutWorker,
} from "./layout-protocol.ts"
import { directionOf, nextInDirection } from "./nav.ts"
import { nodeColor } from "./node-colors.ts"
import { createGraphTrace } from "./trace.ts"

export interface NodeAttributes {
  x: number
  y: number
  readonly size: number
  readonly color: string
  readonly faded: string
  readonly label: string
  readonly index: number
}

/** Neighbours of the hovered node: labelled and drawn on top. */
interface NodeState {
  isNear: boolean
  /** Another node is hovered and this one is not linked to it: drawn faint. */
  isFaded: boolean
}

type GraphRenderer = Sigma<NodeAttributes, Attributes, Attributes, NodeState>

export type GraphTheme = "light" | "dark"

/** `#rrggbb` at `alpha`, the faded colour of a node while another one is hovered. */
export const fadedColor = (hex: string, alpha: number): string => {
  const value = Number.parseInt(hex.slice(1), 16)
  return `rgba(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255}, ${alpha})`
}

const EDGE = { light: "#c4c4cc", dark: "#52525b" }
const EDGE_NEAR = { light: "#8b8b96", dark: "#a1a1aa" }
const LABEL = { light: "#18181b", dark: "#f4f4f5" }

/** Nodes a list without WebGL shows. */
export const FALLBACK_ROWS = 500

/** No WebGL 2 (old browser, GPU blocklisted): the graph is listed instead of drawn. */
export const canDrawGraph = (): boolean =>
  document.createElement("canvas").getContext("webgl2") !== null

/** Links per node id. */
export const nodeDegrees = (data: GraphData): ReadonlyMap<string, number> => {
  const counts = new Map<string, number>()
  for (const edge of data.edges) {
    counts.set(edge.source, (counts.get(edge.source) ?? 0) + 1)
    counts.set(edge.target, (counts.get(edge.target) ?? 0) + 1)
  }
  return counts
}

const TYPE_WORDS = ["doc", "task", "event", "user", "channel", "file", "folder", "tag"] as const
type TypeWord = (typeof TYPE_WORDS)[number]

/** A node type's name in `words`: core's types by name, any other (a component's) as an item. */
export const nodeTypeLabel = (type: string, words: GraphWords): string =>
  (TYPE_WORDS as ReadonlyArray<string>).includes(type) ? words[type as TypeWord] : words.item

/** "Doc: Plan, 3 links": what a list row or the live region says about a node. */
export const describeNode = (node: GraphNode, links: number, words: GraphWords): string =>
  `${nodeTypeLabel(node.type, words)}: ${node.title}, ${(links === 1 ? words.link : words.links).replace("{count}", String(links))}`

/**
 * The Graphology graph of `data`, seeded with the starting positions the layout worker gets, and
 * the edges as pairs of node indexes for the worker.
 */
export const buildGraph = (
  data: GraphData,
  options: {
    readonly rootId: string | undefined
    readonly theme: GraphTheme
    readonly degree: ReadonlyMap<string, number>
  },
) => {
  const graph = new Graph<NodeAttributes>({ multi: true, type: "directed" })
  const positions = seedPositions(data.nodes.length)
  data.nodes.forEach((node, index) => {
    const links = options.degree.get(node.id) ?? 0
    graph.addNode(node.id, {
      x: positions[index * 2] ?? 0,
      y: positions[index * 2 + 1] ?? 0,
      // Small dots that grow with their links, as in Obsidian's graph view.
      size: (node.id === options.rootId ? 6 : 2.5) + Math.min(7, Math.sqrt(links) * 1.2),
      color: nodeColor(node.type),
      faded: fadedColor(nodeColor(node.type), 0.2),
      label: node.title,
      index,
    })
  })
  const indexOf = new Map(data.nodes.map((node, index) => [node.id, index]))
  const edges: number[] = []
  for (const edge of data.edges) {
    const source = indexOf.get(edge.source)
    const target = indexOf.get(edge.target)
    if (source === undefined || target === undefined) continue
    graph.addEdge(edge.source, edge.target, { color: EDGE[options.theme], size: 0.6 })
    edges.push(source, target)
  }
  return { graph, positions, edges }
}

export interface GraphCanvasOptions {
  readonly data: GraphData
  /** The local graph's root: drawn larger, and where Home goes. */
  readonly rootId?: string | undefined
  readonly theme: GraphTheme
  /** A node was clicked, or Enter pressed on the focused one. */
  readonly onOpen: (node: GraphNode) => void
  /** The keyboard focus moved, for the live region. */
  readonly onFocus: (id: string | null) => void
  /** The layout finished. */
  readonly onSettled: () => void
}

export interface GraphCanvas {
  readonly focus: (id: string | null) => void
  /** Handles a key pressed on the canvas; `true` when it was used and its default must stop. */
  readonly keyDown: (key: string) => boolean
  /** The node under the pointer at the last right click, for the canvas menu. */
  readonly rightClicked: () => string | null
  readonly destroy: () => void
}

/** Draws `options.data` into `element` and lays it out. */
export const drawGraph = (element: HTMLElement, options: GraphCanvasOptions): GraphCanvas => {
  const { data, rootId } = options
  const byId = new Map(data.nodes.map((node) => [node.id, node]))
  const { graph, positions, edges } = buildGraph(data, {
    rootId,
    theme: options.theme,
    degree: nodeDegrees(data),
  })
  const theme = options.theme
  const large = data.nodes.length > 2000
  // Hover and focus are item states read by styles, never reducers: Sigma re-runs reducers over
  // every node and edge whenever its graph state changes (each zoom step starts and ends
  // `isZooming`, each pan `isPanning`), while item-state styles refresh only the items whose
  // state changed.
  const renderer: GraphRenderer = new Sigma<NodeAttributes, Attributes, Attributes, NodeState>(
    graph,
    element,
    {
      customNodeState: { isNear: false, isFaded: false },
      // `then` below is Sigma's style-rule shape (`whenState` … `then`), not a thenable.
      /* oxlint-disable unicorn/no-thenable */
      styles: {
        nodes: [
          DEFAULT_STYLES.nodes,
          { labelColor: LABEL[theme] },
          { whenState: "isFaded", then: { color: { attribute: "faded" } } },
          { whenState: "isNear", then: { labelVisibility: "visible", depth: "topNodes" } },
          {
            whenState: "isHighlighted",
            then: { labelVisibility: "visible", depth: "topNodes", backdropVisibility: "visible" },
          },
        ],
        edges: [
          DEFAULT_STYLES.edges,
          { whenState: "isHighlighted", then: { size: 1.5, color: EDGE_NEAR[theme] } },
        ],
      },
      /* oxlint-enable unicorn/no-thenable */
      settings: {
        // While the camera moves only nodes are drawn on large graphs; edges and labels return
        // when it stops.
        hideEdgesOnMove: large,
        hideLabelsOnMove: large,
        // Sizes are screen pixels, so dots stay small whatever the graph's extent (sized in
        // positions, a small graph drew a few huge discs); zooming in still grows them a little,
        // which is when labels fade in.
        itemSizesReference: "screen",
        labelRenderedSizeThreshold: large ? 9 : 5,
        labelDensity: large ? 0.5 : 1,
        allowInvalidContainer: true,
      },
    },
  )
  const trace = createGraphTrace(renderer)

  // When a drag ends, Sigma's mouse captor calls a bare `refresh()` so edges and labels hidden
  // while moving come back (sigma.esm.js, `handleUp`). A bare refresh re-indexes every node and
  // edge; nothing changed but the camera, so one render is enough. Only that call, made in the
  // task right after `mouseup`, is turned into a render; every other refresh is untouched.
  let dragEnded = false
  const refresh = renderer.refresh.bind(renderer)
  renderer.refresh = (refreshOptions) => {
    if (refreshOptions === undefined && dragEnded) {
      dragEnded = false
      trace.note("drag-end")
      return renderer.scheduleRender()
    }
    return refresh(refreshOptions)
  }
  const mouse = renderer.getMouseCaptor()
  const onMouseUp = () => {
    dragEnded = true
    // Queued after the captor's own timeout, so the flag never outlives that call.
    setTimeout(() => {
      dragEnded = false
    }, 0)
  }
  mouse.on("mouseup", onMouseUp)

  const gate = new LayoutGate()
  /** The hovered node whose neighbours and edges are marked, so only those are reset. */
  let marked: string | null = null
  /** Nodes drawn faint while `marked` is hovered. */
  let faded: string[] = []
  const hover = (node: string | null) => {
    if (marked === node) return
    trace.note("hover")
    if (marked !== null) {
      renderer.setNodesState(graph.neighbors(marked), { isNear: false })
      renderer.setEdgesState(graph.edges(marked), { isHighlighted: false })
      renderer.setNodesState(faded, { isFaded: false })
      faded = []
    }
    marked = node
    if (node !== null) {
      const near = new Set(graph.neighbors(node))
      near.add(node)
      // Item states, set once per hover: styles read them without any work per frame.
      faded = graph.filterNodes((key) => !near.has(key))
      renderer.setNodesState(faded, { isFaded: true })
      renderer.setNodesState(
        [...near].filter((key) => key !== node),
        { isNear: true },
      )
      renderer.setEdgesState(graph.edges(node), { isHighlighted: true })
    }
  }
  let rightClicked: string | null = null
  // Nodes sliding under a still cursor during a pan or zoom are not hovers.
  renderer.on("enterNode", ({ node }) => {
    if (!gate.moving) hover(node)
  })
  renderer.on("leaveNode", () => {
    if (!gate.moving) hover(null)
  })
  // Sigma listens on the container itself, so these run before a menu opens.
  renderer.on("rightClickNode", ({ node }) => {
    rightClicked = node
  })
  renderer.on("rightClickStage", () => {
    rightClicked = null
  })
  renderer.on("clickNode", ({ node }) => {
    const target = byId.get(node)
    if (target !== undefined) options.onOpen(target)
  })

  const worker = startLayoutWorker()
  const run = Date.now()
  const control = (type: LayoutControl["type"]) => {
    trace.note(`worker-${type}`)
    worker.postMessage({ type })
  }
  let frame = 0
  const applyLayout = () => {
    frame = 0
    const tick = gate.take(performance.now())
    if (tick === null) {
      // Too soon after the last batch: try again next frame (nothing waits while moving).
      if (gate.waiting && !gate.moving) scheduleLayout()
      return
    }
    // Positions are written into the existing attribute objects: a new object per node per
    // batch would be 5,000 allocations a batch for the collector to reclaim mid-interaction.
    trace.layoutApply(() =>
      graph.updateEachNodeAttributes(
        (_node, attributes) => {
          attributes.x = tick.positions[attributes.index * 2] ?? attributes.x
          attributes.y = tick.positions[attributes.index * 2 + 1] ?? attributes.y
          return attributes
        },
        { attributes: ["x", "y"] },
      ),
    )
    if (tick.done) options.onSettled()
  }
  function scheduleLayout() {
    if (frame === 0) frame = requestAnimationFrame(applyLayout)
  }
  worker.onmessage = (event: MessageEvent<LayoutTick>) => {
    if (event.data.run !== run) return
    gate.push(event.data)
    scheduleLayout()
  }
  let stillTimer: ReturnType<typeof setTimeout> | undefined
  const onCamera = () => {
    const starting = !gate.moving
    const change = gate.setMoving(true)
    if (change !== null) control(change)
    if (starting) hover(null)
    clearTimeout(stillTimer)
    stillTimer = setTimeout(() => {
      const resumed = gate.setMoving(false)
      if (resumed !== null) control(resumed)
      if (gate.waiting) scheduleLayout()
    }, STILL_AFTER_MS)
  }
  const camera = renderer.getCamera()
  camera.on("updated", onCamera)
  // Sigma follows only window resizes. A panel that opens, a separator dragged or a drawer that
  // slides in resizes the container alone: without this the canvas keeps the size it had at
  // mount, which is nothing at all when the graph mounted in a closed or still-opening panel.
  const resized = new ResizeObserver(() => {
    renderer.resize()
    renderer.scheduleRender()
  })
  resized.observe(element)
  worker.postMessage({
    type: "start",
    run,
    count: data.nodes.length,
    positions,
    edges: Int32Array.from(edges),
    iterations: layoutIterations(data.nodes.length),
  })

  let focused: string | null = null
  const focus = (id: string | null) => {
    const previous = focused
    focused = id
    options.onFocus(id)
    if (previous !== null) renderer.setNodeState(previous, { isHighlighted: false })
    if (id === null) return
    renderer.setNodeState(id, { isHighlighted: true })
    const display = renderer.getNodeDisplayData(id)
    const point = renderer.graphToViewport(graph.getNodeAttributes(id))
    const { width, height } = renderer.getDimensions()
    const inView = point.x >= 0 && point.y >= 0 && point.x <= width && point.y <= height
    if (display !== undefined && !inView) {
      // Without motion when the person asked for less of it.
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches
      void camera.animate({ x: display.x, y: display.y }, { duration: reduced ? 0 : 250 })
    }
  }

  const keyDown = (key: string): boolean => {
    if (data.nodes.length === 0) return false
    const direction = directionOf(key)
    if (direction !== null) {
      if (focused === null) {
        focus(rootId ?? data.nodes[0]?.id ?? null)
        return true
      }
      const points = graph.mapNodes((id, attributes) => ({
        id,
        ...renderer.graphToViewport(attributes),
      }))
      const from = points.find((point) => point.id === focused)
      const next = from === undefined ? null : nextInDirection(from, points, direction)
      if (next !== null) focus(next)
      return true
    }
    switch (key) {
      case "Enter": {
        const node = focused === null ? undefined : byId.get(focused)
        if (node === undefined) return false
        options.onOpen(node)
        return true
      }
      case "Home":
        focus(rootId ?? data.nodes[0]?.id ?? null)
        return true
      case "Escape":
        if (focused === null) return false
        focus(null)
        return true
      case "+":
      case "=":
        void camera.zoomIn()
        return true
      case "-":
        void camera.zoomOut()
        return true
      case "0":
        void camera.reset()
        return true
      default:
        return false
    }
  }

  return {
    focus,
    keyDown,
    rightClicked: () => rightClicked,
    destroy: () => {
      control("stop")
      resized.disconnect()
      worker.terminate()
      camera.off("updated", onCamera)
      mouse.off("mouseup", onMouseUp)
      clearTimeout(stillTimer)
      cancelAnimationFrame(frame)
      trace.stop()
      renderer.kill()
    },
  }
}
