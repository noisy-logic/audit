/** Node colour per type, shared by the canvas and its legend; readable on light and dark. */
export const NODE_COLORS: Readonly<Record<string, string>> = {
  doc: "#6366f1",
  task: "#f59e0b",
  event: "#10b981",
  user: "#ec4899",
  channel: "#0ea5e9",
  file: "#a1a1aa",
  folder: "#78716c",
  tag: "#8b5cf6",
}

/** A component's item type has no colour of its own: it takes the one of other items. */
const OTHER = "#14b8a6"

export const nodeColor = (type: string): string => NODE_COLORS[type] ?? OTHER
