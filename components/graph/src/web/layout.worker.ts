/// <reference lib="webworker" />
/**
 * Force layout off the main thread: ForceAtlas2's iteration over typed arrays, in short batches,
 * posting positions after each so the graph settles on screen while it stays interactive. Only
 * the iteration of `graphology-layout-forceatlas2` is used: the graph itself is two matrices, so
 * neither Graphology nor its layout wrapper load here. A `stop` message (or a new `start`) ends the
 * run between batches; `pause` holds it between batches (while the camera moves or the page is
 * hidden) until `resume`. Once the iterations are spent the worker idles: nothing runs while the
 * graph is settled.
 */
import iterate from "graphology-layout-forceatlas2/iterate.js"
import {
  type LayoutMessage,
  type LayoutRequest,
  type LayoutTick,
  layoutMatrices,
  layoutSettings,
  pinNode,
  positionsOf,
} from "./layout-protocol.ts"

declare const self: DedicatedWorkerGlobalScope

/** Time one batch may take before positions are posted. */
const BATCH_MS = 40

interface Run {
  readonly id: number
  /** The view's run number, echoed in ticks. */
  readonly run: number
  readonly nodes: Float32Array
  readonly edges: Float32Array
  readonly settings: ReturnType<typeof layoutSettings>
  remaining: number
  perBatch: number
}

let current: Run | null = null
let runs = 0
let paused = false
/** A batch is queued with `setTimeout`. */
let queued = false

const post = (run: Run, ms: number) => {
  const positions = positionsOf(run.nodes)
  const tick: LayoutTick = { run: run.run, positions, done: run.remaining <= 0, ms }
  self.postMessage(tick, [positions.buffer])
}

const step = () => {
  queued = false
  const run = current
  if (run === null || paused || run.remaining <= 0) return
  const began = performance.now()
  const iterations = Math.min(run.perBatch, run.remaining)
  for (let index = 0; index < iterations; index++) iterate(run.settings, run.nodes, run.edges)
  run.remaining -= iterations
  const elapsed = performance.now() - began
  // Aim each batch at BATCH_MS, so small graphs settle fast and large ones still post often.
  run.perBatch = Math.max(1, Math.round((iterations * BATCH_MS) / Math.max(elapsed, 1)))
  post(run, elapsed)
  if (run.remaining > 0) schedule()
}

const schedule = () => {
  if (queued) return
  queued = true
  setTimeout(step, 0)
}

const start = (request: LayoutRequest) => {
  const { nodes, edges } = layoutMatrices(request)
  current = {
    id: ++runs,
    run: request.run,
    nodes,
    edges,
    settings: layoutSettings(request.count),
    remaining: request.iterations,
    perBatch: 5,
  }
  if (request.iterations <= 0) post(current, 0)
  else schedule()
}

self.addEventListener("message", (event: MessageEvent<LayoutMessage>) => {
  const message = event.data
  switch (message.type) {
    case "start":
      start(message)
      return
    case "stop":
      current = null
      return
    case "pause":
      paused = true
      return
    case "resume":
      paused = false
      if (current !== null && current.remaining > 0) schedule()
      return
    case "pin": {
      if (current === null) return
      pinNode(current.nodes, message.index, message.x, message.y)
      current.remaining = Math.max(current.remaining, message.iterations)
      if (current.remaining > 0) schedule()
      return
    }
  }
})
