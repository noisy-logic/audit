import { expect, test, type CDPSession, type Page } from "@playwright/test"
import { api, unique } from "./helpers.ts"

// Playwright's trace copies the whole page after every key it presses, on the page's own thread:
// in a 2,000-word text that was most of what a keystroke measured.
test.use({ trace: "off" })

/**
 * The description editor's budgets: reading a task downloads no editor; a keystroke in a
 * 2,000-word description costs the editor under 50 ms of work on a phone four times slower than
 * this machine (12.5 ms of CPU here), beyond what the same key costs in a plain field; and opening
 * and closing the editor 50 times leaves the page with the nodes and listeners it had. The numbers
 * are printed (`[task-editor-perf]`) to compare runs.
 */

interface Board {
  readonly id: string
}
interface CreatedTask {
  readonly id: string
  readonly number: number
  readonly version: number
}

/** How much slower than this machine the phone the budget is for is. */
const SLOWDOWN = 4
/** The most a keystroke may cost on that phone, in ms. */
const KEY_BUDGET_MS = 50

const percentile = (values: ReadonlyArray<number>, p: number) => {
  const sorted = values.toSorted((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0
}

/** A description of `count` words in paragraphs of 50 under a heading every ten. */
const longDescription = (count: number) => ({
  type: "doc",
  content: Array.from({ length: count / 50 }, (_, paragraph) => [
    ...(paragraph % 10 === 0
      ? [
          {
            type: "heading",
            attrs: { level: 2 },
            content: [{ type: "text", text: `Section ${paragraph / 10 + 1}` }],
          },
        ]
      : []),
    {
      type: "paragraph",
      content: [
        {
          type: "text",
          text: Array.from(
            { length: 50 },
            (_, word) => `word${(paragraph * 50 + word) % 997}`,
          ).join(" "),
        },
      ],
    },
  ]).flat(),
})

/** The text of `longDescription(count)`, one paragraph a line, for a plain contenteditable. */
const plainText = (count: number) =>
  longDescription(count)
    .content.map((block) => block.content.map((child) => child.text).join(""))
    .join("\n")

/** A fast typist's pace: ten keys a second. Keys sent back to back would measure a queue instead. */
const KEY_INTERVAL_MS = 100

/** A trace event of the timeline: `tdur` is the thread's own CPU time, in µs. */
interface TraceEvent {
  readonly name: string
  readonly ph: string
  readonly pid: number
  readonly tid: number
  readonly ts: number
  readonly tdur?: number
  readonly args?: { readonly data?: { readonly type?: string } }
}

/**
 * Types `text` at a person's pace and returns, for each key, the CPU time the page's main thread
 * spent from that key to the next (handling it, then style, layout and paint), in ms. CPU time,
 * not the clock: a busy machine takes the thread away more often but does not make its work
 * longer, so the number holds on a loaded machine.
 */
const typingCost = async (page: Page, cdp: CDPSession, text: string): Promise<number[]> => {
  const events: TraceEvent[] = []
  const collect = (data: { value: ReadonlyArray<Record<string, unknown>> }) =>
    events.push(...(data.value as unknown as ReadonlyArray<TraceEvent>))
  cdp.on("Tracing.dataCollected", collect)
  const complete = Promise.withResolvers<void>()
  cdp.once("Tracing.tracingComplete", () => complete.resolve())
  await cdp.send("Tracing.start", {
    categories: "devtools.timeline,disabled-by-default-devtools.timeline",
    transferMode: "ReportEvents",
  })
  for (const char of text) {
    await page.keyboard.type(char)
    await page.waitForTimeout(KEY_INTERVAL_MS)
  }
  await cdp.send("Tracing.end")
  await complete.promise
  cdp.off("Tracing.dataCollected", collect)
  const keys = events
    .filter((event) => event.name === "EventDispatch" && event.args?.data?.type === "keydown")
    .toSorted((a, b) => a.ts - b.ts)
  const main = keys[0]
  if (main === undefined) return []
  const tasks = events.filter(
    (event) =>
      event.name === "RunTask" &&
      event.ph === "X" &&
      event.pid === main.pid &&
      event.tid === main.tid,
  )
  return keys.map((key, index) => {
    const end = keys[index + 1]?.ts ?? key.ts + KEY_INTERVAL_MS * 1000
    return (
      tasks
        .filter((task) => task.ts >= key.ts - 1000 && task.ts < end - 1000)
        .reduce((sum, task) => sum + (task.tdur ?? 0), 0) / 1000
    )
  })
}

const openTask = async (page: Page, words: number) => {
  const project = await api<{ id: string; slug: string }>(page.request, "POST", "/api/projects", {
    name: unique("Editor perf"),
  })
  const [board] = await api<ReadonlyArray<Board>>(
    page.request,
    "GET",
    `/api/projects/${project.id}/boards`,
  )
  if (board === undefined) throw new Error("project has no board")
  const task = await api<CreatedTask>(page.request, "POST", `/api/boards/${board.id}/tasks`, {
    title: unique("Long description"),
  })
  await api(page.request, "PATCH", `/api/tasks/${task.id}`, {
    description: longDescription(words),
    version: task.version,
  })
  const editorChunks: string[] = []
  page.on("request", (request) => {
    if (/\/assets\/editors-[\w-]+\.js$/.test(request.url())) editorChunks.push(request.url())
  })
  await page.goto(`/p/${project.slug}/t/${task.number}`)
  await expect(page.getByRole("heading", { name: "Section 1" })).toBeVisible()
  return editorChunks
}

test("reading a task loads no editor; a key in a 2,000-word description costs under 50 ms on a slow phone", async ({
  page,
}) => {
  test.setTimeout(180_000)
  const editorChunks = await openTask(page, 2000)
  await page.waitForTimeout(1000)
  expect(editorChunks).toEqual([])

  const cdp = await page.context().newCDPSession(page)
  await page.getByRole("button", { name: "Edit description" }).click()
  const editor = page.getByRole("textbox", { name: "Description" })
  await expect(editor).toBeFocused({ timeout: 30_000 })
  await editor.getByText("Section 3", { exact: true }).click()
  await page.keyboard.press("End")
  const typed = " typed while measuring the description editor"
  const editorCost = await typingCost(page, cdp, typed)
  // The same keys in a plain contenteditable holding the same text: what the browser alone costs.
  await page.evaluate((text) => {
    const plain = document.createElement("div")
    plain.contentEditable = "true"
    plain.setAttribute("aria-label", "Plain text")
    for (const block of text.split("\n"))
      plain.append(Object.assign(document.createElement("p"), { textContent: block }))
    document.body.append(plain)
    plain.focus()
    const third = plain.children[2] ?? plain
    window.getSelection()?.collapse(third, third.childNodes.length)
  }, plainText(2000))
  const plainCost = await typingCost(page, cdp, typed)
  const slow = (values: ReadonlyArray<number>, p: number) => percentile(values, p) * SLOWDOWN
  // What the browser and the page around spend on the same keys anyway is not the editor's.
  const own = slow(editorCost, 0.95) - slow(plainCost, 0.95)
  console.log(
    `[task-editor-perf] 2,000 words, a key's work at ${SLOWDOWN}x slower: ${editorCost.length} keys, median ${slow(editorCost, 0.5).toFixed(1)} ms, p95 ${slow(editorCost, 0.95).toFixed(1)} ms; plain contenteditable p95 ${slow(plainCost, 0.95).toFixed(1)} ms; editor's own p95 ${own.toFixed(1)} ms`,
  )
  expect(editorCost.length).toBeGreaterThan(30)
  // The plain field is measured the same way: no CPU time there means the trace had none to give.
  expect(percentile(plainCost, 0.5)).toBeGreaterThan(0)
  expect(own).toBeLessThan(KEY_BUDGET_MS)
})

test("opening and closing the editor 50 times returns to the same nodes and listeners", async ({
  page,
}) => {
  test.setTimeout(240_000)
  await openTask(page, 200)
  const cdp = await page.context().newCDPSession(page)
  const counters = async () => {
    await cdp.send("HeapProfiler.collectGarbage")
    return cdp.send("Memory.getDOMCounters")
  }
  const cycle = async () => {
    await page.getByRole("button", { name: "Edit description" }).click()
    const editor = page.getByRole("textbox", { name: "Description" })
    await expect(editor).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(editor).toHaveCount(0)
  }
  // The first openings load the editor and its caches, and the page around it is still filling in
  // on a slow machine; count from after them.
  for (let round = 0; round < 10; round++) await cycle()
  const before = await counters()
  for (let round = 0; round < 50; round++) await cycle()
  const after = await counters()
  console.log(
    `[task-editor-perf] 50 opens: nodes ${before.nodes} → ${after.nodes}, listeners ${before.jsEventListeners} → ${after.jsEventListeners}, documents ${before.documents} → ${after.documents}`,
  )
  // Less than two nodes an opening: the browser may still hold the last editor (some 60 nodes) when
  // it is asked, but not one for each.
  expect(after.nodes - before.nodes).toBeLessThan(100)
  expect(after.jsEventListeners - before.jsEventListeners).toBeLessThanOrEqual(5)
})
