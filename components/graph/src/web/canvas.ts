/**
 * The drawn graph: its nodes and links (`draw.ts`), laid out by ForceAtlas2 in a web worker, moved
 * with the mouse, a finger or the keyboard. Import it lazily, so the drawing and the layout load
 * only with a graph. The interface owns the element, its role and labels, the node menu and the
 * live region; this draws, hovers, lays out, pins dragged nodes and moves the keyboard focus.
 *
 * Keyboard (`keyDown`): arrow keys walk along links to the neighbour that lies that way, Home goes
 * to the root (or the most linked node), Enter opens the focused node, + and - zoom, 0 shows the
 * whole graph and Escape clears the focus. Pointer: drag the background to pan, the wheel or a
 * pinch to zoom, drag a node to pin it, click to open (a first tap only shows it).
 *
 * Nothing runs once the layout has settled: the worker idles and a frame is drawn only when
 * something changed. While the page is hidden the layout pauses.
 */
import type { Graph as GraphData, GraphNode } from "../graph.ts"
import { type Camera, createDrawing, type Marked, shapeId } from "./draw.ts"
import { LayoutGate, STILL_AFTER_MS } from "./layout-gate.ts"
import {
  type LayoutMessage,
  type LayoutTick,
  layoutIterations,
  PIN_ITERATIONS,
  seedPositions,
} from "./layout-protocol.ts"
import { neighbourIds, nodeDegrees, rankNodes } from "./model.ts"
import { directionOf, nextAlongLinks, type ScreenPoint } from "./nav.ts"
import { nodeShape, nodeToken, tokenColors } from "./node-colors.ts"

/** Where nodes are and which keep their place: a saved layout's, or the graph drawn before. */
export interface Placement {
  readonly positions: Readonly<Record<string, readonly [number, number]>>
  /** Nodes that keep their place while the rest settle around them. */
  readonly pinned: ReadonlySet<string>
}

export interface GraphCanvasOptions {
  readonly data: GraphData
  /** The local graph's root: drawn larger, and where Home goes. */
  readonly rootId?: string | undefined
  /** Where nodes start; with every node placed the layout does not run. */
  readonly placement?: Placement | undefined
  /** The person asked for less motion: the graph shows once settled, the camera jumps. */
  readonly reducedMotion: boolean
  /** A node was clicked (a second tap on touch), or Enter pressed on the focused one. */
  readonly onOpen: (node: GraphNode, newTab: boolean) => void
  /** The keyboard focus moved, for the live region. */
  readonly onFocus: (id: string | null) => void
  /** The layout finished. */
  readonly onSettled: () => void
  /** A node was dragged and keeps its new place. */
  readonly onPinned?: (() => void) | undefined
  /** The layout's worker could not start (its file did not load): the graph cannot settle. */
  readonly onFailed: () => void
}

export interface GraphCanvas {
  /** Focuses a node (or none); `reveal` brings it to the middle of the view. */
  readonly focus: (id: string | null, reveal?: boolean) => void
  /** Handles a key pressed on the canvas; `true` when it was used and its default must stop. */
  readonly keyDown: (key: string) => boolean
  /** The node under the pointer at the last right click, for the canvas menu. */
  readonly rightClicked: () => string | null
  /** Where every node is now, and which were pinned. */
  readonly placement: () => Placement
  readonly destroy: () => void
}

/** Pointer travel under which a press is a click, not a drag. */
const CLICK_SLOP = 5

/** Nodes up to which every node is named where its label fits. */
const SMALL = 100

/** Draws `options.data` into `element` and lays it out. */
export const drawGraph = (element: HTMLElement, options: GraphCanvasOptions): GraphCanvas => {
  const { data, rootId, reducedMotion } = options
  // The theme's colours as they apply now: a new theme draws the graph again.
  const tokens = tokenColors(element)
  const count = data.nodes.length
  const indexOf = new Map(data.nodes.map((node, index) => [node.id, index]))
  const degree = nodeDegrees(data)
  const nearIds = neighbourIds(data)
  const ranked = rankNodes(data, degree)
  const home = rootId ?? ranked[0]?.id ?? null
  const rootIndex = rootId === undefined ? null : (indexOf.get(rootId) ?? null)
  const large = count > 2000

  // Nodes as arrays the drawing and the worker read.
  const positions = seedPositions(data.nodes.map((node) => node.id))
  const fixed = new Uint8Array(count)
  const sizes = new Float32Array(count)
  const colors = new Float32Array(count * 4)
  const shapes = new Float32Array(count)
  let placed = 0
  data.nodes.forEach((node, index) => {
    const at = options.placement?.positions[node.id]
    if (at !== undefined) {
      positions[index * 2] = at[0]
      positions[index * 2 + 1] = at[1]
      placed++
      if (options.placement?.pinned.has(node.id) === true) fixed[index] = 1
    }
    // Small dots that grow with their links, as in Obsidian's graph: the most linked are the
    // largest, so their labels come first.
    const links = degree.get(node.id) ?? 0
    sizes[index] = (node.id === rootId ? 6 : 2.5) + Math.min(8, Math.sqrt(links) * 1.3)
    colors.set(tokens.rgba(nodeToken(node.type)), index * 4)
    shapes[index] = shapeId(nodeShape(node.type))
  })
  const allPlaced = placed === count
  const pinned = new Set(options.placement?.pinned ?? [])

  // Links as index pairs (once each way they are drawn), and each node's links for marking.
  const pairs: number[] = []
  const linksOf: number[][] = Array.from({ length: count }, () => [])
  for (const edge of data.edges) {
    const source = indexOf.get(edge.source)
    const target = indexOf.get(edge.target)
    if (source === undefined || target === undefined || source === target) continue
    linksOf[source]!.push(pairs.length)
    linksOf[target]!.push(pairs.length)
    pairs.push(source, target)
  }
  const edgeIndex = Uint32Array.from(pairs)
  const near: Uint32Array[] = data.nodes.map((node) =>
    Uint32Array.from([...(nearIds.get(node.id) ?? [])].flatMap((id) => indexOf.get(id) ?? [])),
  )

  const drawing = createDrawing(
    element,
    {
      count,
      positions,
      sizes,
      colors,
      shapes,
      labels: data.nodes.map((node) => node.title),
      byRank: Uint32Array.from(ranked.map((node) => indexOf.get(node.id) ?? 0)),
    },
    edgeIndex,
    {
      edge: tokens.rgba("control", pairs.length > 40_000 ? 0.12 : pairs.length > 4000 ? 0.25 : 0.5),
      edgeNear: tokens.rgba("fg-subtle", 0.9),
      focus: tokens.rgba("focus"),
      label: tokens.css("fg"),
      halo: tokens.css("surface"),
      font: getComputedStyle(element).fontFamily || "system-ui, sans-serif",
    },
    !large,
  )
  tokens.done()
  // With less motion the graph shows once it has settled, never while it moves.
  if (reducedMotion && !allPlaced) element.style.visibility = "hidden"

  // The camera: fitted to the graph until the person moves it.
  const camera: Camera = { x: 0, y: 0, scale: 1 }
  let fitted = 1
  let userMoved = false
  const fit = () => {
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (let index = 0; index < count; index++) {
      const x = positions[index * 2]!
      const y = positions[index * 2 + 1]!
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
    const { width, height } = drawing.size()
    const span = Math.max(maxX - minX, maxY - minY, 1)
    const room = Math.min(width, height) || Math.max(width, height, 1)
    fitted = count <= 1 ? 1 : (room * 0.82) / span
    camera.x = count === 0 ? 0 : (minX + maxX) / 2
    camera.y = count === 0 ? 0 : (minY + maxY) / 2
    camera.scale = fitted
  }
  fit()

  let hovered: number | null = null
  let focused: number | null = null
  let moving = false
  let frame = 0
  const marked = (): Marked | null => {
    const node = hovered ?? focused
    if (node === null) return null
    const edges = new Uint32Array(linksOf[node]!.length * 2)
    linksOf[node]!.forEach((at, slot) => {
      edges[slot * 2] = edgeIndex[at]!
      edges[slot * 2 + 1] = edgeIndex[at + 1]!
    })
    const nodes = new Uint32Array(near[node]!.length + 1)
    nodes.set(near[node]!)
    nodes[near[node]!.length] = node
    return { node, near: near[node]!, nodes, edges }
  }
  let mark: Marked | null = null
  const remark = () => {
    mark = marked()
    render()
  }
  const paint = () => {
    frame = 0
    drawing.draw({
      camera,
      boost: Math.min(3, Math.max(0.7, Math.sqrt(camera.scale / fitted))),
      marked: mark,
      focused,
      root: rootIndex,
      labels: !(large && moving),
      // A small graph names every node there is room for; a larger one only its larger nodes.
      labelThreshold: count <= SMALL ? 0 : large ? 7.5 : 5,
    })
  }
  function render() {
    if (frame === 0) frame = requestAnimationFrame(paint)
  }

  const gate = new LayoutGate()
  const worker = new Worker(new URL("./layout.worker.ts", import.meta.url), { type: "module" })
  const send = (message: LayoutMessage) => worker.postMessage(message)

  let stillTimer: ReturnType<typeof setTimeout> | undefined
  /** The camera moved: the layout waits and labels rest until it is still. */
  const cameraMoved = () => {
    userMoved = true
    if (!moving) {
      moving = true
      hovered = null
      mark = marked()
      const change = gate.setMoving(true)
      if (change !== null) send({ type: change })
    }
    clearTimeout(stillTimer)
    stillTimer = setTimeout(() => {
      moving = false
      const resumed = gate.setMoving(false)
      if (resumed !== null && !document.hidden) send({ type: resumed })
      if (gate.waiting) scheduleLayout()
      render()
    }, STILL_AFTER_MS)
    render()
  }

  let animation = 0
  const moveCamera = (to: Partial<Camera>) => {
    cancelAnimationFrame(animation)
    const from = { ...camera }
    const target = { ...camera, ...to }
    // Less motion asked for, or a large graph whose every frame costs: the camera jumps, in the
    // one frame that draws the change anyway.
    if (reducedMotion || large) {
      Object.assign(camera, target)
      userMoved = true
      render()
      return
    }
    const began = performance.now()
    const step = (now: number) => {
      const t = Math.min(1, (now - began) / 250)
      const ease = 1 - (1 - t) ** 3
      camera.x = from.x + (target.x - from.x) * ease
      camera.y = from.y + (target.y - from.y) * ease
      camera.scale = from.scale * (target.scale / from.scale) ** ease
      cameraMoved()
      if (t < 1) animation = requestAnimationFrame(step)
    }
    animation = requestAnimationFrame(step)
  }
  const clampScale = (scale: number) => Math.min(fitted * 40, Math.max(fitted * 0.2, scale))
  /** Zooms by `factor` keeping the graph point under `(x, y)` (view pixels) in place. */
  const zoomAt = (factor: number, x: number, y: number) => {
    const { width, height } = drawing.size()
    const scale = clampScale(camera.scale * factor)
    const gx = camera.x + (x - width / 2) / camera.scale
    const gy = camera.y + (y - height / 2) / camera.scale
    camera.x = gx - (x - width / 2) / scale
    camera.y = gy - (y - height / 2) / scale
    camera.scale = scale
    cameraMoved()
  }

  const applyLayout = () => {
    layoutFrame = 0
    const tick = gate.take(performance.now())
    if (tick === null) {
      // Too soon after the last batch: try again next frame (nothing waits while moving).
      if (gate.waiting && !gate.moving) scheduleLayout()
      return
    }
    // With less motion only the settled places are shown.
    if (reducedMotion && !tick.done) return
    for (let index = 0; index < count; index++) {
      if (index === dragging) continue
      positions[index * 2] = tick.positions[index * 2] ?? positions[index * 2]!
      positions[index * 2 + 1] = tick.positions[index * 2 + 1] ?? positions[index * 2 + 1]!
    }
    drawing.positionsChanged()
    if (!userMoved) fit()
    render()
    if (tick.done) {
      element.style.visibility = ""
      options.onSettled()
    }
  }
  let layoutFrame = 0
  function scheduleLayout() {
    if (layoutFrame === 0) layoutFrame = requestAnimationFrame(applyLayout)
  }
  // A worker that does not load fails this graph alone; the page around it carries on.
  worker.addEventListener("error", (event) => {
    event.preventDefault()
    options.onFailed()
  })
  worker.addEventListener("message", (event: MessageEvent<LayoutTick>) => {
    if (event.data.run !== run) return
    gate.push(event.data)
    scheduleLayout()
  })
  const run = Date.now()

  /** The node under `(x, y)` (view pixels), the nearest within its size and a few pixels. */
  const pick = (x: number, y: number): number | null => {
    const boost = Math.min(3, Math.max(0.7, Math.sqrt(camera.scale / fitted)))
    let best: number | null = null
    let bestDistance = Infinity
    for (let index = 0; index < count; index++) {
      const at = drawing.toScreen(camera, index)
      const dx = at.x - x
      const dy = at.y - y
      const reach = sizes[index]! * boost + 4
      const distance = dx * dx + dy * dy
      if (distance <= reach * reach && distance < bestDistance) {
        best = index
        bestDistance = distance
      }
    }
    return best
  }

  // Pointers: a press on a node drags it, on the background pans; two fingers pinch.
  const pointers = new Map<number, { x: number; y: number }>()
  let press: { x: number; y: number; node: number | null; moved: boolean; touch: boolean } | null =
    null
  let dragging: number | null = null
  let pinch: number | null = null
  let rightClicked: string | null = null
  const local = (event: PointerEvent | MouseEvent) => {
    const box = element.getBoundingClientRect()
    return { x: event.clientX - box.left, y: event.clientY - box.top }
  }
  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return
    element.setPointerCapture(event.pointerId)
    const at = local(event)
    pointers.set(event.pointerId, at)
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()]
      pinch = Math.hypot(a!.x - b!.x, a!.y - b!.y)
      press = null
      dragging = null
      return
    }
    press = { ...at, node: pick(at.x, at.y), moved: false, touch: event.pointerType === "touch" }
  }
  let hoverFrame = 0
  let lastMove: { x: number; y: number } | null = null
  const onPointerMove = (event: PointerEvent) => {
    const at = local(event)
    const before = pointers.get(event.pointerId)
    if (before !== undefined) pointers.set(event.pointerId, at)
    if (pinch !== null && pointers.size === 2) {
      const [a, b] = [...pointers.values()]
      const distance = Math.hypot(a!.x - b!.x, a!.y - b!.y)
      zoomAt(distance / pinch, (a!.x + b!.x) / 2, (a!.y + b!.y) / 2)
      if (before !== undefined) {
        camera.x -= (at.x - before.x) / 2 / camera.scale
        camera.y -= (at.y - before.y) / 2 / camera.scale
      }
      pinch = distance
      return
    }
    if (press !== null && before !== undefined) {
      if (!press.moved && Math.hypot(at.x - press.x, at.y - press.y) < CLICK_SLOP) return
      press.moved = true
      if (press.node !== null) {
        dragging = press.node
        const { width, height } = drawing.size()
        positions[dragging * 2] = camera.x + (at.x - width / 2) / camera.scale
        positions[dragging * 2 + 1] = camera.y + (at.y - height / 2) / camera.scale
        drawing.positionsChanged()
        render()
      } else {
        camera.x -= (at.x - before.x) / camera.scale
        camera.y -= (at.y - before.y) / camera.scale
        cameraMoved()
      }
      return
    }
    // Hovering, once a frame; nodes sliding under a still pointer while the camera moves are not.
    if (event.pointerType === "touch" || moving) return
    lastMove = at
    if (hoverFrame === 0)
      hoverFrame = requestAnimationFrame(() => {
        hoverFrame = 0
        const node = lastMove === null ? null : pick(lastMove.x, lastMove.y)
        if (node !== hovered) {
          hovered = node
          element.style.cursor = node === null ? "" : "pointer"
          remark()
        }
      })
  }
  const onPointerUp = (event: PointerEvent) => {
    pointers.delete(event.pointerId)
    if (pointers.size < 2) pinch = null
    const current = press
    press = null
    if (current === null) return
    if (dragging !== null) {
      const index = dragging
      dragging = null
      const id = data.nodes[index]!.id
      pinned.add(id)
      send({
        type: "pin",
        index,
        x: positions[index * 2]!,
        y: positions[index * 2 + 1]!,
        iterations: reducedMotion ? 0 : PIN_ITERATIONS,
      })
      options.onPinned?.()
      return
    }
    if (current.moved) return
    if (current.node === null) {
      if (current.touch) setFocus(null)
      return
    }
    const node = data.nodes[current.node]!
    // A first tap shows a node (its name, its links); a second opens it.
    if (current.touch && focused !== current.node) {
      setFocus(current.node)
      return
    }
    options.onOpen(node, event.ctrlKey || event.metaKey)
  }
  const onPointerLeave = () => {
    if (hovered !== null && press === null) {
      hovered = null
      element.style.cursor = ""
      remark()
    }
  }
  const onWheel = (event: WheelEvent) => {
    event.preventDefault()
    const at = local(event)
    const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY
    zoomAt(Math.exp(-delta * 0.0015), at.x, at.y)
  }
  const onContextMenu = (event: MouseEvent) => {
    const at = local(event)
    const node = pick(at.x, at.y)
    rightClicked = node === null ? null : data.nodes[node]!.id
  }
  element.addEventListener("pointerdown", onPointerDown)
  element.addEventListener("pointermove", onPointerMove)
  element.addEventListener("pointerup", onPointerUp)
  element.addEventListener("pointercancel", onPointerUp)
  element.addEventListener("pointerleave", onPointerLeave)
  element.addEventListener("wheel", onWheel, { passive: false })
  element.addEventListener("contextmenu", onContextMenu)

  // A hidden page lays out nothing; it carries on where it stopped when shown again.
  const onVisibility = () => {
    if (document.hidden) send({ type: "pause" })
    else if (!gate.moving) send({ type: "resume" })
  }
  document.addEventListener("visibilitychange", onVisibility)
  // A panel that opens, a separator dragged or a drawer that slides in resizes the container
  // alone: the drawing follows it.
  const resized = new ResizeObserver(() => {
    drawing.resize()
    if (!userMoved) fit()
    render()
  })
  resized.observe(element)
  send({
    type: "start",
    run,
    count,
    positions: positions.slice(),
    edges: Int32Array.from(pairs),
    fixed,
    iterations: allPlaced ? 0 : layoutIterations(count),
  })
  if (document.hidden) send({ type: "pause" })
  render()

  const setFocus = (index: number | null, reveal = false) => {
    focused = index
    options.onFocus(index === null ? null : data.nodes[index]!.id)
    remark()
    if (index === null) return
    const at = drawing.toScreen(camera, index)
    const { width, height } = drawing.size()
    const inView = at.x >= 0 && at.y >= 0 && at.x <= width && at.y <= height
    if (reveal || !inView) {
      moveCamera({
        x: positions[index * 2]!,
        y: positions[index * 2 + 1]!,
        ...(reveal ? { scale: Math.max(camera.scale, fitted * 1.6) } : {}),
      })
    }
  }
  const toPoint = (index: number): ScreenPoint => ({
    id: String(index),
    ...drawing.toScreen(camera, index),
  })

  const keyDown = (key: string): boolean => {
    if (count === 0) return false
    const direction = directionOf(key)
    if (direction !== null) {
      if (focused === null) {
        setFocus(home === null ? null : (indexOf.get(home) ?? null))
        return true
      }
      const next = nextAlongLinks(
        toPoint(focused),
        [...near[focused]!].map(toPoint),
        () => Array.from({ length: count }, (_, index) => toPoint(index)),
        direction,
      )
      if (next !== null) setFocus(Number(next))
      return true
    }
    switch (key) {
      case "Enter": {
        if (focused === null) return false
        options.onOpen(data.nodes[focused]!, false)
        return true
      }
      case "Home":
        setFocus(home === null ? null : (indexOf.get(home) ?? null))
        return true
      case "Escape":
        if (focused === null) return false
        setFocus(null)
        return true
      case "+":
      case "=":
        moveCamera({ scale: clampScale(camera.scale * 1.5) })
        return true
      case "-":
        moveCamera({ scale: clampScale(camera.scale / 1.5) })
        return true
      case "0": {
        const keep = { ...camera }
        fit()
        const target = { ...camera }
        Object.assign(camera, keep)
        moveCamera(target)
        return true
      }
      default:
        return false
    }
  }

  return {
    focus: (id, reveal = false) => setFocus(id === null ? null : (indexOf.get(id) ?? null), reveal),
    keyDown,
    rightClicked: () => rightClicked,
    placement: () => {
      const at: Record<string, readonly [number, number]> = {}
      data.nodes.forEach((node, index) => {
        at[node.id] = [
          Math.round(positions[index * 2]! * 100) / 100,
          Math.round(positions[index * 2 + 1]! * 100) / 100,
        ]
      })
      return { positions: at, pinned: new Set(pinned) }
    },
    destroy: () => {
      send({ type: "stop" })
      worker.terminate()
      resized.disconnect()
      element.removeEventListener("pointerdown", onPointerDown)
      element.removeEventListener("pointermove", onPointerMove)
      element.removeEventListener("pointerup", onPointerUp)
      element.removeEventListener("pointercancel", onPointerUp)
      element.removeEventListener("pointerleave", onPointerLeave)
      element.removeEventListener("wheel", onWheel)
      element.removeEventListener("contextmenu", onContextMenu)
      document.removeEventListener("visibilitychange", onVisibility)
      clearTimeout(stillTimer)
      cancelAnimationFrame(frame)
      cancelAnimationFrame(layoutFrame)
      cancelAnimationFrame(hoverFrame)
      cancelAnimationFrame(animation)
      drawing.destroy()
    },
  }
}
