import { describe, expect, test } from "bun:test"
import { type Box, stepBox } from "../../src/web/nav.ts"

const box = (left: number, top: number, width = 100, height = 20): Box => ({
  left,
  top,
  width,
  height,
})

describe("stepBox", () => {
  // A week: Monday's heading and two events, Tuesday's heading and one event lower down.
  const monday = box(0, 0)
  const mondayMorning = box(0, 100, 100, 40)
  const mondayNoon = box(0, 300, 100, 40)
  const tuesday = box(100, 0)
  const tuesdayNoon = box(100, 310, 100, 40)
  const boxes = [monday, tuesday, mondayMorning, mondayNoon, tuesdayNoon]

  test("Down and Up stay in the day, to the nearest place below or above", () => {
    expect(stepBox("ArrowDown", monday, boxes)).toBe(2)
    expect(stepBox("ArrowDown", mondayMorning, boxes)).toBe(3)
    expect(stepBox("ArrowUp", mondayNoon, boxes)).toBe(2)
    expect(stepBox("ArrowDown", mondayNoon, boxes)).toBeUndefined()
  })

  test("Left and Right go to the next day, at the nearest height", () => {
    expect(stepBox("ArrowRight", mondayNoon, boxes)).toBe(4)
    expect(stepBox("ArrowRight", monday, boxes)).toBe(1)
    expect(stepBox("ArrowLeft", tuesdayNoon, boxes)).toBe(3)
    expect(stepBox("ArrowRight", tuesday, boxes)).toBeUndefined()
  })

  test("a bar over several days is reached from each of them", () => {
    const bar = box(0, 40, 200)
    expect(stepBox("ArrowDown", tuesday, [monday, tuesday, bar])).toBe(2)
  })

  test("Home and End go to the first and the last place", () => {
    expect(stepBox("Home", tuesdayNoon, boxes)).toBe(0)
    expect(stepBox("End", monday, boxes)).toBe(4)
  })
})
