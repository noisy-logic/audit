/**
 * Each node type's colour and shape, shared by the canvas and its legend. Colours are the app's
 * palette at the shade that keeps 3:1 against the page in each theme (WCAG 1.4.11); the shape
 * tells types apart without colour.
 */
export type GraphTheme = "light" | "dark"

export type NodeShape = "circle" | "square" | "diamond" | "triangle"

const COLORS: Readonly<Record<GraphTheme, Readonly<Record<string, string>>>> = {
  light: {
    doc: "#4f46e5",
    task: "#b45309",
    event: "#047857",
    user: "#be185d",
    channel: "#0369a1",
    file: "#52525b",
    folder: "#57534e",
    tag: "#7c3aed",
  },
  dark: {
    doc: "#818cf8",
    task: "#fbbf24",
    event: "#34d399",
    user: "#f472b6",
    channel: "#38bdf8",
    file: "#a1a1aa",
    folder: "#a8a29e",
    tag: "#a78bfa",
  },
}

/** A component's item type has no colour of its own: it takes the one of other items. */
const OTHER: Readonly<Record<GraphTheme, string>> = { light: "#0f766e", dark: "#2dd4bf" }

const SHAPES: Readonly<Record<string, NodeShape>> = {
  doc: "circle",
  tag: "circle",
  task: "square",
  file: "square",
  folder: "square",
  user: "triangle",
  channel: "triangle",
}

export const nodeColor = (type: string, theme: GraphTheme): string =>
  COLORS[theme][type] ?? OTHER[theme]

/** Docs and tags are dots, tasks, files and folders squares, people and channels triangles, other items diamonds. */
export const nodeShape = (type: string): NodeShape => SHAPES[type] ?? "diamond"
