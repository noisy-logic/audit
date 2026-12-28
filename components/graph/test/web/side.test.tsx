import "../../../../packages/web-core/test/dom.ts"
import { expect, test } from "bun:test"
import { mountSlot } from "@audit/component-sdk/testing/web"
import type { SideViewProps } from "@audit/component-sdk/web"
import web from "../../src/web.tsx"

/** Lets the fake server's answers (promises, no timers) reach the view. */
const settle = async () => {
  for (let turn = 0; turn < 40; turn++) await Bun.sleep(0)
}

const PLAN = { id: "plan", type: "doc", title: "Plan", href: "/docs/plan", depth: 0 }
const NOTES = { id: "notes", type: "doc", title: "Notes", href: "/docs/notes", depth: 1 }
const FAR = { id: "far", type: "task", title: "Far", href: "/p/eng/t/1", depth: 2 }

test("a doc's graph starts at the person's reach, follows a change of its links and of the reach", async () => {
  const asked: string[] = []
  let linked = false
  const view = await mountSlot(
    web.sideViews!.graph!,
    { docId: "plan", projectId: null } satisfies SideViewProps,
    {
      componentId: "graph",
      routes: ({ method, path }) => {
        if (method === "GET" && path === "/types")
          return { types: ["doc", "task", "tag"], defaults: { depth: 1, types: ["doc", "task"] } }
        if (method === "GET" && path.startsWith("/graph?")) {
          asked.push(path)
          const two = path.includes("depth=2")
          return {
            nodes: linked ? [PLAN, NOTES, ...(two ? [FAR] : [])] : [PLAN],
            edges: linked
              ? [
                  { source: "notes", target: "plan", kind: "wikilink" },
                  ...(two ? [{ source: "far", target: "notes", kind: "wikilink" }] : []),
                ]
              : [],
            truncated: false,
          }
        }
        return undefined
      },
    },
  )
  await settle()
  expect(asked).toEqual(["/graph?root=plan&depth=1"])
  const legend = () =>
    [...view.element.querySelectorAll("[aria-label='Legend'] li")]
      .map((item) => item.textContent?.replace(/\s+/g, " "))
      .join(", ")
  expect(legend()).toBe("Docs 1")
  expect(view.element.textContent).toContain("Nothing links here yet.")

  // Someone links to the doc: the graph asks again, once things are quiet.
  linked = true
  view.publish("links", { itemId: "plan" })
  await Bun.sleep(900)
  await settle()
  expect(asked.length).toBe(2)
  expect(legend()).toBe("Docs 2")

  const twoSteps = [...view.element.querySelectorAll<HTMLInputElement>("input[type=radio]")].find(
    (input) => input.value === "2",
  )
  twoSteps!.click()
  await settle()
  expect(asked.at(-1)).toBe("/graph?root=plan&depth=2")
  expect(legend()).toBe("Docs 2, Tasks 1")

  // A change elsewhere asks nothing.
  view.publish("links", { itemId: "unrelated" })
  await Bun.sleep(900)
  expect(asked.length).toBe(3)
  view.unmount()
  expect(view.listeners()).toBe(0)
})
