import "../../../../packages/web-core/test/dom.ts"
import { expect, test } from "bun:test"
import { mountSlot } from "@audit/component-sdk/testing/web"
import type { PageProps } from "@audit/component-sdk/web"
import web from "../../src/web.tsx"

/** Lets the fake server's answers (promises, no timers) reach the page. */
const settle = async () => {
  for (let turn = 0; turn < 40; turn++) await Bun.sleep(0)
}

const page = (search: string): PageProps => ({
  page: "/",
  params: {},
  search: new URLSearchParams(search),
  setTitle: () => {},
})

const mountPage = (search: string) =>
  mountSlot(web.pages!["/"]!, page(search), {
    componentId: "calendar",
    routes: ({ method, path }) => {
      if (method === "GET" && path === "/calendars") return []
      if (method === "GET" && path.startsWith("/events?")) return []
      if (method === "GET" && path.startsWith("/tasks")) return []
      return undefined
    },
  })

const dailyButton = (element: HTMLElement) =>
  [...element.querySelectorAll("button")].find((button) =>
    button.getAttribute("aria-label")?.startsWith("Daily note for "),
  )

test("the daily note button opens the person's note of the day shown", async () => {
  const shown = await mountPage("view=day&date=2026-02-03")
  await settle()
  const button = dailyButton(shown.element)
  expect(button?.getAttribute("aria-label")).toBe("Daily note for Tuesday, February 3, 2026")
  button!.click()
  await settle()
  expect(shown.dailyNotes).toEqual([{ date: "2026-02-03", projectId: null }])
  shown.unmount()
})
