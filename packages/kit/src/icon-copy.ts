import { createRoot } from "solid-js"
import type { Icon } from "./button.tsx"

/**
 * An icon drawn once, when the module asking for it loads, then copied for each use: for icons
 * drawn by the hundred, on every card of a long list. Lucide's component builds each one anew (its
 * props split, two memos, a component per path), as much as the rest of a card costs to draw.
 * Drawn outside any render, so its attributes are set at once, never left for a transition.
 */
export const iconCopies = (icon: Icon, size: number): (() => Node) => {
  const drawn = createRoot((dispose) => {
    const svg = icon({ size, "aria-hidden": "true" }) as Node
    dispose()
    return svg
  })
  return () => drawn.cloneNode(true)
}
