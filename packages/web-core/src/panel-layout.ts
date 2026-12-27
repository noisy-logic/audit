/** Pane sizes from a resizable group, by panel id, in percent. */
export type PanelLayout = Record<string, number>

/** The sizes kept under `key`, or `undefined` for the defaults. */
export function readPanelLayout(key: string): PanelLayout | undefined {
  try {
    const raw = localStorage.getItem(key)
    if (raw === null) return undefined
    const parsed: unknown = JSON.parse(raw)
    if (parsed === null || typeof parsed !== "object") return undefined
    const layout: PanelLayout = {}
    for (const [id, size] of Object.entries(parsed)) {
      if (typeof size === "number") layout[id] = size
    }
    return layout
  } catch {
    return undefined
  }
}

export function writePanelLayout(key: string, layout: PanelLayout): void {
  try {
    localStorage.setItem(key, JSON.stringify(layout))
  } catch {
    // Storage unavailable: the panes fall back to their default sizes next visit.
  }
}
