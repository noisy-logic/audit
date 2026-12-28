import { expect, test, type Page } from "@playwright/test"
import { enableGraph, OWNER_STATE } from "./helpers.ts"
import {
  focusPlainField,
  type InputCost,
  inputCost,
  KEY_BUDGET_MS,
  percentile,
  SLOWDOWN,
} from "./support/typing-cost.ts"
import { requireWebGL2 } from "./support/webgl.ts"

// Playwright's trace copies the whole page after every key and pointer move, on the page's own
// thread: it would be measured as the graph's work.
test.use({ storageState: OWNER_STATE, viewport: { width: 1600, height: 1000 }, trace: "off" })

// A shared machine has slow minutes: the budget holds when one of three tries meets it.
test.describe.configure({ retries: 2 })

test.beforeEach(async ({ page }) => {
  await enableGraph(page.request)
})

const NODES = 5000
const LINKS_PER_NODE = 20

/**
 * Budgets for 5,000 nodes and 100,000 links. Each is the main thread's own CPU time on a phone
 * `SLOWDOWN` times slower than this machine, less what the browser alone spends on the same
 * input over a plain element in the same run (`inputCost`): the clock would measure how busy the
 * machine is, CPU time measures the work.
 *
 * - a pointer move of a pan, while the layout still runs in its worker: one frame, 50 ms;
 * - a frame of a zoom step, once settled: 50 ms;
 * - an arrow key walking along links, with what it draws: 50 ms (`KEY_BUDGET_MS`);
 * - two seconds once settled, untouched: at most 40 ms of the main thread in all, so nothing
 *   runs (no layout applied, no drawing);
 * - drawn within 15 s of navigation (the answer's 100,000 links read and laid out), and the
 *   layout settled within 60 s, off the main thread.
 */
const BUDGET = {
  firstDrawMs: 15_000,
  layoutSettledMs: 60_000,
  frameMs: 50,
  keyMs: KEY_BUDGET_MS,
  idleMs: 40,
}

const nodeId = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`

/** A synthetic graph: every node a doc, each linked to pseudo-random others. */
const syntheticGraph = () => {
  let seed = 7
  const random = () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647
  const nodes = Array.from({ length: NODES }, (_, index) => ({
    id: nodeId(index),
    type: "doc",
    title: `Doc ${index}`,
    href: `/docs/${nodeId(index)}`,
    projectId: null,
  }))
  const edges = Array.from({ length: NODES * LINKS_PER_NODE }, (_, index) => ({
    source: nodeId(index % NODES),
    target: nodeId(Math.floor(random() * NODES)),
    kind: "wikilink",
  })).filter((edge) => edge.source !== edge.target)
  return { nodes, edges, truncated: false }
}

/** p95 of the CPU per input at the phone's speed. */
const slow = (costs: ReadonlyArray<InputCost>, per: (cost: InputCost) => number) =>
  percentile(costs.map(per), 0.95) * SLOWDOWN

const perFrame = (cost: InputCost) => cost.cpu / Math.max(cost.frames, 1)

/** A drag of 30 pointer moves at a person's pace from the middle of `box`. */
const pan = async (page: Page, box: { x: number; y: number; width: number; height: number }) => {
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  for (let step = 1; step <= 30; step++) {
    await page.mouse.move(x + step * 8, y + step * 4)
    await page.waitForTimeout(40)
  }
  await page.mouse.up()
}

/** Eight wheel steps, in and out, each given time to finish. */
const zoom = async (page: Page, box: { x: number; y: number; width: number; height: number }) => {
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  for (let step = 0; step < 8; step++) {
    await page.mouse.wheel(0, step % 2 === 0 ? -300 : 300)
    await page.waitForTimeout(400)
  }
}

const ARROWS = ["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp", "ArrowRight", "ArrowDown"]

test("a graph of 5,000 nodes and 100,000 links stays movable", async ({ page }) => {
  test.setTimeout(240_000)
  // The graph route answers with a fixture: the spec measures the browser, not the server.
  const graph = syntheticGraph()
  await page.route(
    (url) => url.pathname === "/api/components/graph/graph",
    (route) => route.fulfill({ json: graph }),
  )
  await page.goto("/")
  await requireWebGL2(page)
  const cdp = await page.context().newCDPSession(page)

  const started = Date.now()
  await page.goto("/graph")
  const view = page.getByRole("application", { name: "Workspace graph" })
  await expect(view).toHaveAttribute("data-node-count", String(NODES), { timeout: 30_000 })
  await expect(view.locator("canvas").first()).toBeVisible()
  const firstDrawMs = Date.now() - started
  const box = (await view.boundingBox())!

  // Pan while the layout still runs in its worker.
  const panning = await inputCost(cdp, () => pan(page, box), "mousemove", 40)

  await expect(view).toHaveAttribute("data-layout", "done", { timeout: BUDGET.layoutSettledMs })
  const layoutSettledMs = Date.now() - started

  // Settled and untouched, the page does nothing.
  await page.waitForTimeout(500)
  const idle = await inputCost(
    cdp,
    async () => {
      await page.keyboard.press("Shift")
      await page.waitForTimeout(2000)
    },
    "keydown",
    2000,
  )

  const zooming = await inputCost(cdp, () => zoom(page, box), "wheel", 400)

  await view.focus()
  await view.press("Home")
  // Keys and reads go to the element itself, as over the plain field below: a locator would look
  // the drawing up by its role in the whole page before each, and that would be measured too.
  const drawing = (await view.elementHandle())!
  const focusedAfter: Array<string | null> = []
  const walking = await inputCost(
    cdp,
    async () => {
      for (const key of ARROWS) {
        await page.keyboard.press(key)
        await page.waitForTimeout(150)
        focusedAfter.push(await drawing.getAttribute("data-focused"))
      }
    },
    "keydown",
    150,
  )

  // What the browser alone spends on the same input, over a plain element covering the page.
  await page.evaluate(() => {
    const plain = document.createElement("div")
    plain.style.cssText = "position:fixed;inset:0;z-index:2147483647;background:transparent"
    document.body.append(plain)
  })
  const panningPlain = await inputCost(cdp, () => pan(page, box), "mousemove", 40)
  const zoomingPlain = await inputCost(cdp, () => zoom(page, box), "wheel", 400)
  await focusPlainField(page, ["one two three four five six seven"], 0)
  const walkingPlain = await inputCost(
    cdp,
    async () => {
      for (const key of ARROWS) {
        await page.keyboard.press(key)
        await page.waitForTimeout(150)
        await drawing.getAttribute("data-focused")
      }
    },
    "keydown",
    150,
  )

  const numbers = {
    nodes: graph.nodes.length,
    links: graph.edges.length,
    firstDrawMs,
    layoutSettledMs,
    panMoveMs: slow(panning, (cost) => cost.cpu),
    panMovePlainMs: slow(panningPlain, (cost) => cost.cpu),
    zoomFrameMs: slow(zooming, perFrame),
    zoomFramePlainMs: slow(zoomingPlain, perFrame),
    keyMs: slow(walking, (cost) => cost.cpu),
    keyPlainMs: slow(walkingPlain, (cost) => cost.cpu),
    idleMs: idle.reduce((sum, cost) => sum + cost.cpu, 0),
  }
  console.log(`graph performance at ${SLOWDOWN}x slower: ${JSON.stringify(numbers)}`)

  expect(panning.length).toBeGreaterThan(20)
  expect(zooming.length).toBeGreaterThan(5)
  expect(walking.length).toBe(ARROWS.length)
  // Every arrow key moved the focus to another node.
  for (const [index, id] of focusedAfter.entries()) {
    expect(id).not.toBeNull()
    expect(id).not.toBe(focusedAfter[index - 1] ?? null)
  }
  expect(firstDrawMs).toBeLessThan(BUDGET.firstDrawMs)
  expect(layoutSettledMs).toBeLessThan(BUDGET.layoutSettledMs)
  expect(numbers.panMoveMs - numbers.panMovePlainMs).toBeLessThan(BUDGET.frameMs)
  expect(numbers.zoomFrameMs - numbers.zoomFramePlainMs).toBeLessThan(BUDGET.frameMs)
  expect(numbers.keyMs - numbers.keyPlainMs).toBeLessThan(BUDGET.keyMs)
  expect(numbers.idleMs).toBeLessThan(BUDGET.idleMs)
})
