/**
 * Keyboard navigation over a drawn graph: arrow keys walk along links, to the neighbour that lies
 * that way on screen, preferring nodes straight ahead over ones off to the side.
 */

export type Direction = "up" | "down" | "left" | "right"

export interface ScreenPoint {
  readonly id: string
  readonly x: number
  readonly y: number
}

export const directionOf = (key: string): Direction | null => {
  switch (key) {
    case "ArrowUp":
      return "up"
    case "ArrowDown":
      return "down"
    case "ArrowLeft":
      return "left"
    case "ArrowRight":
      return "right"
    default:
      return null
  }
}

/**
 * The node to focus after moving `direction` from `from` (screen coordinates, y down), or `null`
 * when nothing lies that way. Candidates must be within 60° of the direction; the score adds
 * twice the sideways offset to the distance ahead, so a node in line wins over a closer one at an
 * angle.
 */
export const nextInDirection = (
  from: ScreenPoint,
  points: ReadonlyArray<ScreenPoint>,
  direction: Direction,
  /** Half the angle of the cone a candidate must be in. */
  cone = Math.PI / 3,
): string | null => {
  let best: { id: string; score: number } | null = null
  const limit = Math.tan(Math.min(cone, Math.PI / 2 - 1e-6))
  for (const point of points) {
    if (point.id === from.id) continue
    const dx = point.x - from.x
    const dy = point.y - from.y
    const ahead =
      direction === "right" ? dx : direction === "left" ? -dx : direction === "down" ? dy : -dy
    const side = Math.abs(direction === "left" || direction === "right" ? dy : dx)
    if (ahead <= 0 || side > ahead * limit) continue
    const score = ahead + 2 * side
    if (best === null || score < best.score) best = { id: point.id, score }
  }
  return best?.id ?? null
}

/**
 * The node to focus after moving `direction` from `from` along links: a neighbour within 60° of
 * the direction, else any neighbour on that side; a node without neighbours that way steps to
 * the nearest node in that direction, so the keyboard never gets stuck on an island.
 */
export const nextAlongLinks = (
  from: ScreenPoint,
  neighbours: ReadonlyArray<ScreenPoint>,
  all: () => ReadonlyArray<ScreenPoint>,
  direction: Direction,
): string | null =>
  nextInDirection(from, neighbours, direction) ??
  nextInDirection(from, neighbours, direction, Math.PI / 2) ??
  nextInDirection(from, all(), direction)
