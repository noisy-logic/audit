import { expect, test } from "bun:test"
import { dispatchComponentRealtime, onComponentRealtime } from "./realtime.ts"

const push = (componentId: string, topic: string, data: unknown) =>
  dispatchComponentRealtime({ componentId, topic, data } as Parameters<
    typeof dispatchComponentRealtime
  >[0])
const soon = () => new Promise((resolve) => setTimeout(resolve))

test("what a component's server said before its code was here reaches the code once it listens", async () => {
  const heard: Array<unknown> = []
  push("early-bird", "availability", { available: false })
  push("early-bird", "availability", { available: true })
  onComponentRealtime("early-bird", "availability", (data) => heard.push(data))
  await soon()
  // The last word only: each push says how things stand now.
  expect(heard).toEqual([{ available: true }])

  push("early-bird", "availability", { available: false })
  expect(heard).toHaveLength(2)
})

test("a part of a component opened later hears only what is said from then on", async () => {
  const heard: Array<unknown> = []
  push("late-panel", "proposals", 1)
  onComponentRealtime("late-panel", "availability", () => {})
  await soon()
  push("late-panel", "proposals", 2)
  onComponentRealtime("late-panel", "proposals", (data) => heard.push(data))
  await soon()
  expect(heard).toEqual([])
})
