/**
 * Each node type's colour and shape, shared by the canvas and its legend. Colours are the app's
 * tokens, each 3:1 or more against the page in both themes (WCAG 1.4.11): the theme-aware status
 * colours for core's main types, chart colours for the rest. The shape tells types apart without
 * colour.
 */
export type NodeShape = "circle" | "square" | "diamond" | "triangle"

const TOKENS: Readonly<Record<string, string>> = {
  doc: "info",
  task: "warning",
  event: "success",
  user: "chart-3",
  channel: "chart-1",
  file: "fg-subtle",
  folder: "fg-subtle",
  tag: "chart-4",
}

/** A component's item type has no colour of its own: it takes the one of other items. */
const OTHER = "accent-preset-teal"

const SHAPES: Readonly<Record<string, NodeShape>> = {
  doc: "circle",
  tag: "circle",
  task: "square",
  file: "square",
  folder: "square",
  user: "triangle",
  channel: "triangle",
}

/** The design token (without `--`) a node type is drawn in. */
export const nodeToken = (type: string): string => TOKENS[type] ?? OTHER

/** A node type's colour as CSS, for what the page draws itself (the legend's swatches). */
export const nodeColor = (type: string): string => `var(--${nodeToken(type)})`

/** Docs and tags are dots, tasks, files and folders squares, people and channels triangles, other items diamonds. */
export const nodeShape = (type: string): NodeShape => SHAPES[type] ?? "diamond"

/**
 * Reads design tokens as `[r, g, b]` in 0…1, as they apply in `element` now, for the WebGL
 * drawing, which takes no CSS: a token's colour goes through the style system (which resolves
 * `var()` and relative colours), then through one pixel of a 2D canvas (which turns any colour
 * space into sRGB).
 */
export const tokenColors = (element: HTMLElement) => {
  const probe = document.createElement("span")
  probe.style.display = "none"
  element.append(probe)
  const pixel = document.createElement("canvas")
  pixel.width = pixel.height = 1
  const paint = pixel.getContext("2d", { willReadFrequently: true })!
  const cache = new Map<string, { readonly css: string; readonly rgb: readonly number[] }>()
  const read = (token: string) => {
    const known = cache.get(token)
    if (known !== undefined) return known
    probe.style.color = `var(--${token})`
    const css = getComputedStyle(probe).color
    paint.clearRect(0, 0, 1, 1)
    paint.fillStyle = css
    paint.fillRect(0, 0, 1, 1)
    const [r = 0, g = 0, b = 0] = paint.getImageData(0, 0, 1, 1).data
    const color = { css, rgb: [r / 255, g / 255, b / 255] }
    cache.set(token, color)
    return color
  }
  return {
    /** The token's colour with `alpha`, as RGBA in 0…1. */
    rgba: (token: string, alpha = 1): [number, number, number, number] => {
      const [r = 0, g = 0, b = 0] = read(token).rgb
      return [r, g, b, alpha]
    },
    /** The token's colour as CSS, for a 2D canvas. */
    css: (token: string) => read(token).css,
    done: () => probe.remove(),
  }
}
