import { expect, test, type Page } from "@playwright/test"
import { api, unique } from "./helpers.ts"

// A shared CI machine has slow minutes: the budget holds when one of three tries meets it.
test.describe.configure({ retries: 2 })

/**
 * The description editor's budgets, at 4× CPU slowdown: reading a task downloads no editor, a
 * keystroke in a 2,000-word description reaches the screen within 50 ms, and opening and closing
 * the editor 50 times leaves the page with the nodes and listeners it had. The numbers are printed
 * (`[task-editor-perf]`) to compare runs.
 */

interface Board {
  readonly id: string
}
interface CreatedTask {
  readonly id: string
  readonly number: number
  readonly version: number
}

/** One frame at 60 Hz: what typing in a plain field costs on an idle machine. */
const FRAME_MS = 1000 / 60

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

/** Time from each keystroke's input event to the next frame after it, in ms. */
const typingLatency = async (page: Page, text: string) => {
  await page.evaluate(() => {
    const samples: number[] = []
    Object.assign(window, { __typingSamples: samples })
    document.addEventListener(
      "beforeinput",
      () => {
        const start = performance.now()
        requestAnimationFrame(() => setTimeout(() => samples.push(performance.now() - start)))
      },
      { capture: true },
    )
  })
  for (const char of text) await page.keyboard.type(char)
  await page.waitForTimeout(500)
  return page.evaluate((): number[] => {
    const samples: unknown = Reflect.get(window, "__typingSamples")
    return Array.isArray(samples) ? samples.filter((value) => typeof value === "number") : []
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

test("reading a task loads no editor; typing in a 2,000-word description stays under 50 ms a key", async ({
  page,
}) => {
  test.setTimeout(180_000)
  const editorChunks = await openTask(page, 2000)
  await page.waitForTimeout(1000)
  expect(editorChunks).toEqual([])

  const cdp = await page.context().newCDPSession(page)
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 })
  await page.getByRole("button", { name: "Edit description" }).click()
  const editor = page.getByRole("textbox", { name: "Description" })
  await expect(editor).toBeFocused({ timeout: 30_000 })
  await editor.getByText("Section 3", { exact: true }).click()
  await page.keyboard.press("End")
  const typed = " typed while measuring the description editor"
  const samples = await typingLatency(page, typed)
  // The same keys in a plain contenteditable holding the same text, in the same run: what the
  // machine costs this minute, which the editor is not to be blamed for.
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
  const plain = await typingLatency(page, typed)
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 })
  const median = percentile(samples, 0.5)
  const p95 = percentile(samples, 0.95)
  const plainP95 = percentile(plain, 0.95)
  // Beyond one frame, the plain field's latency is the machine's load: it comes off the editor's.
  const own = p95 - Math.max(0, plainP95 - FRAME_MS)
  console.log(
    `[task-editor-perf] 2,000 words at 4x CPU: ${samples.length} keys, median ${median.toFixed(1)} ms, p95 ${p95.toFixed(1)} ms; plain contenteditable p95 ${plainP95.toFixed(1)} ms; editor's own p95 ${own.toFixed(1)} ms`,
  )
  expect(samples.length).toBeGreaterThan(30)
  expect(plain.length).toBeGreaterThan(30)
  expect(own).toBeLessThan(50)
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
  // The first opening loads the editor and its caches; count from after it.
  await cycle()
  const before = await counters()
  for (let round = 0; round < 50; round++) await cycle()
  const after = await counters()
  console.log(
    `[task-editor-perf] 50 opens: nodes ${before.nodes} → ${after.nodes}, listeners ${before.jsEventListeners} → ${after.jsEventListeners}, documents ${before.documents} → ${after.documents}`,
  )
  expect(after.nodes - before.nodes).toBeLessThanOrEqual(before.nodes * 0.02)
  expect(after.jsEventListeners - before.jsEventListeners).toBeLessThanOrEqual(5)
})
