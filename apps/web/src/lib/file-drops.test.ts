import "../../test/dom.ts"
import { afterAll, describe, expect, test } from "bun:test"
import { refuseStrayFileDrops } from "./file-drops.ts"

const app = document.body.appendChild(document.createElement("main"))
refuseStrayFileDrops(app)
afterAll(() => app.remove())

/** A drag event over `target` carrying `types`; returns whether the browser's default was stopped. */
const drag = (type: "dragover" | "drop", target: Element, types: string[], taken = false) => {
  const event = new Event(type, { bubbles: true, cancelable: true })
  const dataTransfer = { types, dropEffect: "copy" }
  Object.defineProperty(event, "dataTransfer", { value: dataTransfer })
  if (taken) target.addEventListener(type, (taking) => taking.preventDefault(), { once: true })
  target.dispatchEvent(event)
  return { stopped: event.defaultPrevented, dropEffect: dataTransfer.dropEffect }
}

describe("files dropped where nothing takes them", () => {
  test("are refused instead of opened by the browser", () => {
    const stray = app.appendChild(document.createElement("div"))
    expect(drag("dragover", stray, ["Files"])).toEqual({ stopped: true, dropEffect: "none" })
    expect(drag("drop", stray, ["Files"]).stopped).toBe(true)
  })

  test("a place that takes files keeps its own drop, and text drags are left alone", () => {
    const zone = app.appendChild(document.createElement("div"))
    expect(drag("dragover", zone, ["Files"], true).dropEffect).toBe("copy")
    expect(drag("dragover", zone, ["text/plain"]).stopped).toBe(false)
  })

  test("a file input keeps the browser's handling", () => {
    const input = app.appendChild(document.createElement("input"))
    input.type = "file"
    expect(drag("drop", input, ["Files"]).stopped).toBe(false)
  })
})
