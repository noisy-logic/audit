import { describe, expect, test } from "bun:test"
import { seedPositions } from "../../src/web/layout-protocol.ts"

const ids = Array.from(
  { length: 200 },
  (_, n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
)

const placeOf = (list: ReadonlyArray<string>, positions: Float32Array) =>
  new Map(list.map((id, index) => [id, [positions[index * 2], positions[index * 2 + 1]]]))

describe("seedPositions", () => {
  test("a node starts in the same place whatever order the answer lists it in", () => {
    const listed = placeOf(ids, seedPositions(ids))
    const reversed = ids.toReversed()
    const again = placeOf(reversed, seedPositions(reversed))
    for (const id of ids) expect(again.get(id)).toEqual(listed.get(id)!)
  })

  test("nodes whose ids differ by one character start apart", () => {
    const positions = seedPositions(ids)
    const seen = new Set<string>()
    for (let index = 0; index < ids.length; index++)
      seen.add(`${positions[index * 2]!.toFixed(3)},${positions[index * 2 + 1]!.toFixed(3)}`)
    expect(seen.size).toBe(ids.length)
  })
})
