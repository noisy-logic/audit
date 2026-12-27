/**
 * The WebGL graph: Sigma over a Graphology graph, laid out by ForceAtlas2 in a web worker.
 * Imported lazily (`graph-view.tsx`), so Sigma, Graphology and the layout stay out of the app shell.
 *
 * Keyboard: the canvas is one focusable element. Arrow keys move to the nearest node in that
 * direction, Home goes back to the root, Enter opens the focused node, + and - zoom, 0 resets the
 * view and Escape clears the focus. A live region announces the focused node.
 */
import { plural } from "@lingui/core/macro"
import { useLingui } from "@lingui/react/macro"
import Graph from "graphology"
import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactElement,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react"
import type { Attributes } from "graphology-types"
import { DEFAULT_STYLES, Sigma } from "sigma"
import type { Graph as GraphData, GraphNode, GraphNodeType } from "@audit/domain/graph/schema"
import { useTheme } from "@audit/ui/theme.tsx"
import { directionOf, nextInDirection } from "@audit/web-core/graph/nav"
import { createGraphTrace } from "@audit/web-core/graph/trace"
import { LayoutGate, STILL_AFTER_MS } from "@audit/web-core/graph/layout-gate"
import {
  type LayoutControl,
  layoutIterations,
  startLayoutWorker,
  type LayoutTick,
  seedPositions,
} from "@audit/web-core/graph/layout-protocol"
import { NODE_COLORS } from "@audit/web-core/graph/node-colors"
import { nodeMenuTarget } from "./node-target.ts"
import { EntityContextMenu } from "../actions/entity-menu.tsx"
import type { EntityTarget } from "../actions/types.ts"

export interface GraphCanvasProps {
  readonly data: GraphData
  /** The local graph's root: drawn larger, and where Home goes. */
  readonly rootId?: string
  readonly label: string
  readonly onOpen: (node: GraphNode) => void
}

type GraphRenderer = Sigma<NodeAttributes, Attributes, Attributes, NodeState>

interface NodeAttributes {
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

/** `#rrggbb` at `alpha`, the faded colour of a node while another one is hovered. */
const fadedColor = (hex: string, alpha: number) => {
  const value = Number.parseInt(hex.slice(1), 16)
  return `rgba(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255}, ${alpha})`
}

const EDGE = { light: "#c4c4cc", dark: "#52525b" }
const EDGE_NEAR = { light: "#8b8b96", dark: "#a1a1aa" }
const LABEL = { light: "#18181b", dark: "#f4f4f5" }
/** Nodes the no-WebGL list shows. */
const FALLBACK_ROWS = 500

/** A row with its node's menu (Open, Copy link), or the bare row for a node without a page. */
const NodeMenu = ({
  target,
  children,
}: {
  readonly target: EntityTarget | null
  readonly children: ReactElement
}) =>
  target === null ? children : <EntityContextMenu target={target}>{children}</EntityContextMenu>

export default function GraphCanvas({ data, rootId, label, onOpen }: GraphCanvasProps) {
  const { t } = useLingui()
  const dark = useTheme().resolvedTheme === "dark"
  const container = useRef<HTMLDivElement>(null)
  const helpId = useId()
  const sigma = useRef<GraphRenderer | null>(null)
  const focusedRef = useRef<string | null>(null)
  /** The node under the pointer at the last right click, which the canvas menu acts on. */
  const rightClicked = useRef<string | null>(null)
  const [focused, setFocused] = useState<string | null>(null)
  /** The graph whose layout finished. */
  const [settledFor, setSettledFor] = useState<GraphData | null>(null)
  /** No WebGL 2 (old browser, GPU blocklisted): the graph is listed instead of drawn. */
  const unsupported = useMemo(
    () => document.createElement("canvas").getContext("webgl2") === null,
    [],
  )
  const callbacks = useRef({ onOpen })
  useEffect(() => {
    callbacks.current = { onOpen }
  })
  const byId = useMemo(() => new Map(data.nodes.map((node) => [node.id, node])), [data])
  const degree = useMemo(() => {
    const counts = new Map<string, number>()
    for (const edge of data.edges) {
      counts.set(edge.source, (counts.get(edge.source) ?? 0) + 1)
      counts.set(edge.target, (counts.get(edge.target) ?? 0) + 1)
    }
    return counts
  }, [data])

  useEffect(() => {
    const element = container.current
    if (element === null || unsupported) return
    const theme = dark ? "dark" : "light"
    const graph = new Graph<NodeAttributes>({ multi: true, type: "directed" })
    const positions = seedPositions(data.nodes.length)
    data.nodes.forEach((node, index) => {
      const links = degree.get(node.id) ?? 0
      graph.addNode(node.id, {
        x: positions[index * 2] ?? 0,
        y: positions[index * 2 + 1] ?? 0,
        // Small dots that grow with their links, as in Obsidian's graph view.
        size: (node.id === rootId ? 6 : 2.5) + Math.min(7, Math.sqrt(links) * 1.2),
        color: NODE_COLORS[node.type],
        faded: fadedColor(NODE_COLORS[node.type], 0.2),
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
      graph.addEdge(edge.source, edge.target, { color: EDGE[theme], size: 0.6 })
      edges.push(source, target)
    }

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
              then: {
                labelVisibility: "visible",
                depth: "topNodes",
                backdropVisibility: "visible",
              },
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
    sigma.current = renderer

    // When a drag ends, Sigma's mouse captor calls a bare `refresh()` so edges and labels hidden
    // while moving come back (sigma.esm.js, `handleUp`). A bare refresh re-indexes every node and
    // edge; nothing changed but the camera, so one render is enough. Only that call, made in the
    // task right after `mouseup`, is turned into a render; every other refresh is untouched.
    let dragEnded = false
    const refresh = renderer.refresh.bind(renderer)
    renderer.refresh = (options) => {
      if (options === undefined && dragEnded) {
        dragEnded = false
        trace.note("drag-end")
        return renderer.scheduleRender()
      }
      return refresh(options)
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
    const trace = createGraphTrace(renderer)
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
    // Nodes sliding under a still cursor during a pan or zoom are not hovers.
    renderer.on("enterNode", ({ node }) => {
      if (!gate.moving) hover(node)
    })
    renderer.on("leaveNode", () => {
      if (!gate.moving) hover(null)
    })
    // Sigma listens on the container itself, so these run before the menu opens.
    renderer.on("rightClickNode", ({ node }) => {
      rightClicked.current = node
    })
    renderer.on("rightClickStage", () => {
      rightClicked.current = null
    })
    renderer.on("clickNode", ({ node }) => {
      const target = byId.get(node)
      if (target !== undefined) callbacks.current.onOpen(target)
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
      if (tick.done) setSettledFor(data)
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

    return () => {
      control("stop")
      resized.disconnect()
      worker.terminate()
      camera.off("updated", onCamera)
      mouse.off("mouseup", onMouseUp)
      clearTimeout(stillTimer)
      cancelAnimationFrame(frame)
      trace.stop()
      renderer.kill()
      sigma.current = null
    }
  }, [data, rootId, dark, byId, degree, unsupported])

  const focus = (id: string | null) => {
    const previous = focusedRef.current
    focusedRef.current = id
    setFocused(id)
    const renderer = sigma.current
    if (renderer === null) return
    if (previous !== null) renderer.setNodeState(previous, { isHighlighted: false })
    if (id === null) return
    renderer.setNodeState(id, { isHighlighted: true })
    const display = renderer.getNodeDisplayData(id)
    const point = renderer.graphToViewport(
      renderer.getGraph().getNodeAttributes(id) as NodeAttributes,
    )
    const { width, height } = renderer.getDimensions()
    const inView = point.x >= 0 && point.y >= 0 && point.x <= width && point.y <= height
    if (display !== undefined && !inView) {
      // Without motion when the person asked for less of it.
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches
      void renderer
        .getCamera()
        .animate({ x: display.x, y: display.y }, { duration: reduced ? 0 : 250 })
    }
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const renderer = sigma.current
    if (renderer === null || data.nodes.length === 0) return
    const camera = renderer.getCamera()
    const start = focused ?? rootId ?? data.nodes[0]?.id ?? null
    const direction = directionOf(event.key)
    if (direction !== null) {
      event.preventDefault()
      if (focused === null) return focus(start)
      const graph = renderer.getGraph()
      const points = graph.mapNodes((id, attributes) => ({
        id,
        ...renderer.graphToViewport(attributes as NodeAttributes),
      }))
      const from = points.find((point) => point.id === focused)
      const next = from === undefined ? null : nextInDirection(from, points, direction)
      if (next !== null) focus(next)
      return
    }
    switch (event.key) {
      case "Enter": {
        const node = focused === null ? undefined : byId.get(focused)
        if (node === undefined) return
        event.preventDefault()
        callbacks.current.onOpen(node)
        return
      }
      case "Home":
        event.preventDefault()
        focus(rootId ?? data.nodes[0]?.id ?? null)
        return
      case "Escape":
        if (focused !== null) {
          event.preventDefault()
          focus(null)
        }
        return
      case "+":
      case "=":
        event.preventDefault()
        void camera.zoomIn()
        return
      case "-":
        event.preventDefault()
        void camera.zoomOut()
        return
      case "0":
        event.preventDefault()
        void camera.reset()
        return
    }
  }

  const typeLabel: Record<GraphNodeType, string> = {
    doc: t`Doc`,
    task: t`Task`,
    event: t`Event`,
    user: t`Person`,
    channel: t`Channel`,
    file: t`File`,
    tag: t`Tag`,
  }
  const menuTargetAt = (event: MouseEvent) => {
    // A pointer opens the menu of the node under it; the keyboard (button 0), the focused node's.
    const id = event.button === 2 ? rightClicked.current : focused
    const node = id === null ? undefined : byId.get(id)
    return node === undefined ? null : nodeMenuTarget(node)
  }
  const current = focused === null ? undefined : byId.get(focused)
  const links = focused === null ? 0 : (degree.get(focused) ?? 0)

  if (unsupported) {
    return (
      <div className="h-full overflow-auto p-3 pt-14 pb-28 text-sm">
        <p className="mb-2 text-fg-muted">
          {t`This browser cannot draw the graph (no WebGL 2), so it is listed instead.`}
        </p>
        <ul aria-label={label} className="space-y-1">
          {data.nodes.slice(0, FALLBACK_ROWS).map((node) => (
            <li key={node.id}>
              <NodeMenu target={nodeMenuTarget(node)}>
                <button
                  type="button"
                  className="text-start hover:underline"
                  onClick={() => callbacks.current.onOpen(node)}
                >
                  {t`${typeLabel[node.type]}: ${node.title}, ${plural(degree.get(node.id) ?? 0, { one: "# link", other: "# links" })}`}
                </button>
              </NodeMenu>
            </li>
          ))}
        </ul>
      </div>
    )
  }

  return (
    <>
      {/* Right-click on a node, or Shift+F10 on the focused one, gives its menu. */}
      <EntityContextMenu targetAt={menuTargetAt}>
        {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/no-noninteractive-tabindex -- the graph is one keyboard-operated widget (role application). */}
        <div
          ref={container}
          role="application"
          aria-roledescription={t`graph`}
          aria-label={label}
          aria-describedby={helpId}
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the focusable graph widget.
          tabIndex={0}
          data-node-count={data.nodes.length}
          data-edge-count={data.edges.length}
          data-layout={settledFor === data ? "done" : "running"}
          data-focused={focused ?? ""}
          onKeyDown={onKeyDown}
          className="focus-visible:ring-focus relative h-full w-full rounded-md focus-visible:ring-2 focus-visible:outline-none"
        />
      </EntityContextMenu>
      <p id={helpId} className="sr-only">
        {t`Arrow keys move between nodes, Enter opens the selected one, Home returns to the start, plus and minus zoom.`}
      </p>
      <p aria-live="polite" className="sr-only" data-testid="graph-focus">
        {current === undefined
          ? ""
          : t`${typeLabel[current.type]}: ${current.title}, ${plural(links, { one: "# link", other: "# links" })}`}
      </p>
    </>
  )
}
