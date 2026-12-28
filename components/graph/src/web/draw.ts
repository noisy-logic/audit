/**
 * The graph's pixels: links as one WebGL 2 line batch and nodes as one batch of points, both read
 * from the same buffer of positions, so a layout step is one upload and moving the camera is a
 * few uniforms. A marked node (hovered or focused) fades the rest and draws itself, its links and
 * its neighbours again on top: work in proportion to its links, never to the graph. Labels are
 * drawn on a 2D canvas above, the largest nodes first, each only where no other label is.
 */
import type { NodeShape } from "./node-colors.ts"

export interface Camera {
  /** The graph point at the middle of the view. */
  x: number
  y: number
  /** Pixels per graph unit. */
  scale: number
}

export interface DrawNodes {
  readonly count: number
  /** `x, y` per node, in graph units; updated in place by the layout. */
  readonly positions: Float32Array
  /** Radius in pixels at the fitted zoom. */
  readonly sizes: Float32Array
  /** RGBA per node, 0…1. */
  readonly colors: Float32Array
  readonly shapes: Float32Array
  readonly labels: ReadonlyArray<string>
  /** Node indexes, the most linked first: the order labels are placed in. */
  readonly byRank: Uint32Array
}

const SHAPE_ID: Readonly<Record<NodeShape, number>> = {
  circle: 0,
  square: 1,
  diamond: 2,
  triangle: 3,
}

export const shapeId = (shape: NodeShape) => SHAPE_ID[shape]

/** `#rrggbb` as RGBA in 0…1. */
export const rgba = (hex: string, alpha = 1): [number, number, number, number] => {
  const value = Number.parseInt(hex.slice(1), 16)
  return [((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255, alpha]
}

const VIEW = `
uniform vec2 u_center;
uniform float u_scale;
uniform vec2 u_half;
vec4 place(vec2 p) {
  vec2 at = (p - u_center) * u_scale / u_half;
  return vec4(at.x, -at.y, 0.0, 1.0);
}`

const POINT_VERTEX = `#version 300 es
in vec2 a_pos;
in float a_size;
in vec4 a_color;
in float a_shape;
${VIEW}
uniform float u_dpr;
uniform float u_boost;
uniform float u_grow;
uniform float u_alpha;
out vec4 v_color;
flat out int v_shape;
void main() {
  gl_Position = place(a_pos);
  gl_PointSize = (a_size * u_boost + u_grow) * 2.0 * u_dpr;
  v_color = vec4(a_color.rgb, a_color.a * u_alpha);
  v_shape = int(a_shape + 0.5);
}`

// Each shape as a distance that is 1 on its edge: circle, square, diamond, triangle pointing up.
const POINT_FRAGMENT = `#version 300 es
precision mediump float;
in vec4 v_color;
flat in int v_shape;
uniform vec4 u_override;
out vec4 color;
void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  float d;
  if (v_shape == 0) d = length(q);
  else if (v_shape == 1) d = max(abs(q.x), abs(q.y)) / 0.8;
  else if (v_shape == 2) d = abs(q.x) + abs(q.y);
  else d = max(q.y + 0.05, 0.866 * abs(q.x) - 0.5 * q.y + 0.05) / 0.55;
  float edge = max(fwidth(d), 0.001);
  float a = 1.0 - smoothstep(1.0 - edge, 1.0, d);
  vec4 c = u_override.a > 0.0 ? u_override : v_color;
  color = vec4(c.rgb * c.a * a, c.a * a);
}`

const LINE_VERTEX = `#version 300 es
in vec2 a_pos;
${VIEW}
void main() {
  gl_Position = place(a_pos);
}`

const LINE_FRAGMENT = `#version 300 es
precision mediump float;
uniform vec4 u_color;
out vec4 color;
void main() {
  color = vec4(u_color.rgb * u_color.a, u_color.a);
}`

const compile = (gl: WebGL2RenderingContext, vertex: string, fragment: string) => {
  const program = gl.createProgram()
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type)!
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
      throw new Error(gl.getShaderInfoLog(shader) ?? "shader")
    gl.attachShader(program, shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS))
    throw new Error(gl.getProgramInfoLog(program) ?? "program")
  return program
}

export interface DrawStyle {
  readonly edge: readonly [number, number, number, number]
  readonly edgeNear: readonly [number, number, number, number]
  readonly focus: readonly [number, number, number, number]
  readonly label: string
  /** The page behind the labels, drawn around their letters so links do not cross them. */
  readonly halo: string
  readonly font: string
}

/** What to draw over the faded graph: a node, its links and its neighbours. */
export interface Marked {
  readonly node: number
  readonly near: Uint32Array
  readonly edges: Uint32Array
}

export interface Frame {
  readonly camera: Camera
  /** How much nodes grow with the zoom. */
  readonly boost: number
  readonly marked: Marked | null
  readonly focused: number | null
  /** Labels are left out while the camera moves on a large graph. */
  readonly labels: boolean
  /** Nodes smaller than this many pixels have no label unless marked. */
  readonly labelThreshold: number
}

/** The two canvases of a graph and what they hold. */
export const createDrawing = (
  element: HTMLElement,
  nodes: DrawNodes,
  edges: Uint32Array,
  style: DrawStyle,
  /** Multisampled edges; a large graph goes without, as resolving them costs every frame. */
  antialias: boolean,
) => {
  const canvas = document.createElement("canvas")
  const text = document.createElement("canvas")
  for (const layer of [canvas, text]) {
    layer.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block"
    layer.setAttribute("aria-hidden", "true")
    element.append(layer)
  }
  text.style.pointerEvents = "none"
  const gl = canvas.getContext("webgl2", { antialias, premultipliedAlpha: true })
  if (gl === null) throw new Error("WebGL 2 is not available")
  const ctx = text.getContext("2d")!
  const points = compile(gl, POINT_VERTEX, POINT_FRAGMENT)
  const lines = compile(gl, LINE_VERTEX, LINE_FRAGMENT)

  const buffer = (target: number, data: ArrayBufferView, usage: number) => {
    const handle = gl.createBuffer()
    gl.bindBuffer(target, handle)
    gl.bufferData(target, data, usage)
    return handle
  }
  const positions = buffer(gl.ARRAY_BUFFER, nodes.positions, gl.DYNAMIC_DRAW)
  const sizes = buffer(gl.ARRAY_BUFFER, nodes.sizes, gl.STATIC_DRAW)
  const colors = buffer(gl.ARRAY_BUFFER, nodes.colors, gl.STATIC_DRAW)
  const shapes = buffer(gl.ARRAY_BUFFER, nodes.shapes, gl.STATIC_DRAW)
  const edgeIndex = buffer(gl.ELEMENT_ARRAY_BUFFER, edges, gl.STATIC_DRAW)
  const markIndex = gl.createBuffer()

  const attribute = (
    program: WebGLProgram,
    name: string,
    handle: WebGLBuffer | null,
    size: number,
  ) => {
    const at = gl.getAttribLocation(program, name)
    if (at < 0) return
    gl.bindBuffer(gl.ARRAY_BUFFER, handle)
    gl.enableVertexAttribArray(at)
    gl.vertexAttribPointer(at, size, gl.FLOAT, false, 0, 0)
  }
  const pointVao = gl.createVertexArray()
  gl.bindVertexArray(pointVao)
  attribute(points, "a_pos", positions, 2)
  attribute(points, "a_size", sizes, 1)
  attribute(points, "a_color", colors, 4)
  attribute(points, "a_shape", shapes, 1)
  const lineVao = gl.createVertexArray()
  gl.bindVertexArray(lineVao)
  attribute(lines, "a_pos", positions, 2)
  gl.bindVertexArray(null)

  const uniforms = (program: WebGLProgram, names: ReadonlyArray<string>) =>
    Object.fromEntries(names.map((name) => [name, gl.getUniformLocation(program, name)]))
  const pointAt = uniforms(points, [
    "u_center",
    "u_scale",
    "u_half",
    "u_dpr",
    "u_boost",
    "u_grow",
    "u_alpha",
    "u_override",
  ])
  const lineAt = uniforms(lines, ["u_center", "u_scale", "u_half", "u_color"])

  let width = 0
  let height = 0
  let dpr = 1
  const resize = () => {
    width = element.clientWidth
    height = element.clientHeight
    dpr = window.devicePixelRatio || 1
    for (const layer of [canvas, text]) {
      layer.width = Math.max(1, Math.round(width * dpr))
      layer.height = Math.max(1, Math.round(height * dpr))
    }
  }
  resize()

  /** Label widths, measured once per node. */
  const widths = new Float32Array(nodes.count).fill(-1)
  const shown = (label: string) => (label.length > 48 ? `${label.slice(0, 47)}…` : label)

  const view = (camera: Camera, at: Record<string, WebGLUniformLocation | null>) => {
    gl.uniform2f(at["u_center"]!, camera.x, camera.y)
    gl.uniform1f(at["u_scale"]!, camera.scale)
    gl.uniform2f(at["u_half"]!, width / 2, height / 2)
  }

  const drawLines = (
    frame: Frame,
    color: readonly number[],
    index: WebGLBuffer | null,
    count: number,
  ) => {
    gl.useProgram(lines)
    gl.bindVertexArray(lineVao)
    view(frame.camera, lineAt)
    gl.uniform4f(lineAt["u_color"]!, color[0]!, color[1]!, color[2]!, color[3]!)
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index)
    gl.drawElements(gl.LINES, count, gl.UNSIGNED_INT, 0)
  }

  const drawPoints = (
    frame: Frame,
    options: { alpha: number; grow?: number; override?: readonly number[]; only?: number },
  ) => {
    gl.useProgram(points)
    gl.bindVertexArray(pointVao)
    view(frame.camera, pointAt)
    gl.uniform1f(pointAt["u_dpr"]!, dpr)
    gl.uniform1f(pointAt["u_boost"]!, frame.boost)
    gl.uniform1f(pointAt["u_grow"]!, options.grow ?? 0)
    gl.uniform1f(pointAt["u_alpha"]!, options.alpha)
    const o = options.override ?? [0, 0, 0, 0]
    gl.uniform4f(pointAt["u_override"]!, o[0]!, o[1]!, o[2]!, o[3]!)
    if (options.only === undefined) gl.drawArrays(gl.POINTS, 0, nodes.count)
    else gl.drawElements(gl.POINTS, options.only, gl.UNSIGNED_INT, 0)
  }

  const toScreen = (camera: Camera, index: number) => ({
    x: (nodes.positions[index * 2]! - camera.x) * camera.scale + width / 2,
    y: (nodes.positions[index * 2 + 1]! - camera.y) * camera.scale + height / 2,
  })

  /** Whether the label layer holds anything to clear. */
  let written = false
  const drawLabels = (frame: Frame) => {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    if (written) ctx.clearRect(0, 0, width, height)
    written = frame.labels
    if (!frame.labels) return
    ctx.font = `12px ${style.font}`
    ctx.textBaseline = "middle"
    ctx.lineJoin = "round"
    ctx.lineWidth = 3
    ctx.strokeStyle = style.halo
    ctx.fillStyle = style.label
    const placed: number[] = []
    const fits = (x: number, y: number, w: number, h: number) => {
      for (let at = 0; at < placed.length; at += 4) {
        if (
          x < placed[at]! + placed[at + 2]! &&
          placed[at]! < x + w &&
          y < placed[at + 1]! + placed[at + 3]! &&
          placed[at + 1]! < y + h
        )
          return false
      }
      return true
    }
    const label = (index: number, always: boolean) => {
      const radius = nodes.sizes[index]! * frame.boost
      if (!always && radius < frame.labelThreshold) return
      const { x, y } = toScreen(frame.camera, index)
      if (x < -200 || y < -20 || x > width + 20 || y > height + 20) return
      const words = shown(nodes.labels[index] ?? "")
      if (widths[index]! < 0) widths[index] = ctx.measureText(words).width
      const left = x + radius + 4
      const box = [left - 2, y - 8, widths[index]! + 4, 16] as const
      if (!fits(...box)) return
      placed.push(...box)
      ctx.strokeText(words, left, y)
      ctx.fillText(words, left, y)
    }
    // The marked node and its neighbours first, then the rest by rank, up to 300 labels.
    if (frame.focused !== null) label(frame.focused, true)
    if (frame.marked !== null) {
      label(frame.marked.node, true)
      for (const index of frame.marked.near) label(index, true)
    }
    if (frame.marked !== null) return
    for (let rank = 0; rank < nodes.count && placed.length < 1200; rank++) {
      label(nodes.byRank[rank]!, false)
    }
  }

  return {
    toScreen,
    size: () => ({ width, height }),
    resize,
    /** The layout moved the nodes: one upload. */
    positionsChanged: () => {
      gl.bindBuffer(gl.ARRAY_BUFFER, positions)
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, nodes.positions)
    },
    draw: (frame: Frame) => {
      gl.viewport(0, 0, canvas.width, canvas.height)
      gl.clearColor(0, 0, 0, 0)
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.enable(gl.BLEND)
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
      const marked = frame.marked
      const faded = marked !== null
      drawLines(
        frame,
        faded ? [style.edge[0], style.edge[1], style.edge[2], style.edge[3] * 0.35] : style.edge,
        edgeIndex,
        edges.length,
      )
      drawPoints(frame, { alpha: faded ? 0.16 : 1 })
      if (marked !== null) {
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, markIndex)
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, marked.edges, gl.STREAM_DRAW)
        drawLines(frame, style.edgeNear, markIndex, marked.edges.length)
        const subset = new Uint32Array(marked.near.length + 1)
        subset.set(marked.near)
        subset[marked.near.length] = marked.node
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, markIndex)
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, subset, gl.STREAM_DRAW)
        drawPoints(frame, { alpha: 1, only: subset.length })
      }
      if (frame.focused !== null) {
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, markIndex)
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, Uint32Array.of(frame.focused), gl.STREAM_DRAW)
        drawPoints(frame, { alpha: 1, grow: 4, override: style.focus, only: 1 })
        drawPoints(frame, { alpha: 1, only: 1 })
      }
      drawLabels(frame)
    },
    destroy: () => {
      gl.getExtension("WEBGL_lose_context")?.loseContext()
      canvas.remove()
      text.remove()
    },
  }
}

export type Drawing = ReturnType<typeof createDrawing>
