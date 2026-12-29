/**
 * Arrow keys across the board: the board is one Tab stop, and the arrows move between what it
 * shows (day headings, events, task due dates, "+N more") by where they are drawn, so the same
 * keys work in the month, the time grid and the agenda.
 */

export interface Box {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

/** Pixels within which two places count as one column or one row. */
const SLACK = 4

const centre = (box: Box) => ({ x: box.left + box.width / 2, y: box.top + box.height / 2 })

const overlapsAcross = (a: Box, b: Box) =>
  a.left < b.left + b.width - SLACK && b.left < a.left + a.width - SLACK

/**
 * The index among `boxes` that `key` moves to from `from`, or `undefined`. Up and Down go to the
 * nearest place above or below that shares some of its width (the same day); Left and Right go to
 * the nearest column on that side, at the height closest to the one left; Home and End go to the
 * first and the last place.
 */
export const stepBox = (key: string, from: Box, boxes: ReadonlyArray<Box>): number | undefined => {
  if (boxes.length === 0) return undefined
  if (key === "Home") return 0
  if (key === "End") return boxes.length - 1
  const start = centre(from)
  let best: number | undefined
  let bestScore = Number.POSITIVE_INFINITY
  if (key === "ArrowUp" || key === "ArrowDown") {
    const down = key === "ArrowDown"
    boxes.forEach((box, index) => {
      if (box === from || !overlapsAcross(box, from)) return
      const point = centre(box)
      const distance = down ? point.y - start.y : start.y - point.y
      if (distance <= SLACK) return
      const score = distance * 1000 + Math.abs(point.x - start.x)
      if (score < bestScore) {
        bestScore = score
        best = index
      }
    })
    return best
  }
  if (key !== "ArrowLeft" && key !== "ArrowRight") return undefined
  const right = key === "ArrowRight"
  const ahead = boxes
    .map((box, index) => ({ index, point: centre(box), box }))
    .filter(
      ({ box, point }) => box !== from && (right ? point.x - start.x : start.x - point.x) > SLACK,
    )
  if (ahead.length === 0) return undefined
  const nearest = Math.min(...ahead.map(({ point }) => Math.abs(point.x - start.x)))
  for (const { index, point } of ahead) {
    if (Math.abs(point.x - start.x) > nearest + SLACK) continue
    const score = Math.abs(point.y - start.y)
    if (score < bestScore) {
      bestScore = score
      best = index
    }
  }
  return best
}
