import "../../../../test/dom.ts"
import { afterEach, expect, test } from "bun:test"
import { act, cleanup } from "@testing-library/react"
import { renderWithProviders } from "../../../../test/render.tsx"

// Dynamic: the Lingui macro mock in test/dom.ts must be installed before the import graph loads.
const { BarChartView } = await import("./charts.tsx")

const RealObserver = globalThis.ResizeObserver
const texts = () => [...document.querySelectorAll("svg[role=img] text")]
afterEach(() => {
  cleanup()
  globalThis.ResizeObserver = RealObserver
})

test("chart text stays 12 px when the chart is drawn at half its width", async () => {
  const observers: Array<ResizeObserverCallback> = []
  globalThis.ResizeObserver = class {
    constructor(callback: ResizeObserverCallback) {
      observers.push(callback)
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  const labels = ["January", "February", "March", "April", "May", "June", "July", "August"]
  await renderWithProviders(
    <BarChartView
      title="Signups"
      labels={labels}
      series={[{ name: "Signups", values: [1, 2, 3, 4, 5, 6, 7, 8] }]}
      unit=""
      caption=""
    />,
  )
  expect(texts().every((text) => text.getAttribute("font-size") === "12")).toBe(true)
  // The 480-unit chart is drawn 240 px wide, as in a narrow panel.
  act(() => {
    for (const callback of observers)
      callback([{ contentRect: { width: 240 } } as ResizeObserverEntry], {} as ResizeObserver)
  })
  expect(texts().every((text) => text.getAttribute("font-size") === "24")).toBe(true)
  // Fewer month labels then, so the larger ones do not overlap.
  const months = texts().filter((text) => /^[A-Z]/.test(text.textContent ?? ""))
  expect(months.length).toBe(4)
})
