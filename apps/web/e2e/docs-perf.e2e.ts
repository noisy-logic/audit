import { expect, test } from "@playwright/test"
import { OWNER_STATE, api, unique } from "./helpers.ts"
import {
  KEY_BUDGET_MS,
  SLOWDOWN,
  focusPlainField,
  percentile,
  typingCost,
} from "./support/typing-cost.ts"

// A shared CI machine has slow minutes: the budget holds when one of three tries meets it.
test.describe.configure({ retries: 2 })

/**
 * Editing speed budgets: a keystroke in a 5,000-word doc costs the editor under 50 ms of work on a
 * phone four times slower than this machine, beyond what the same key costs in a plain field; and
 * a doc opens quickly from the tree of a project with 1,000 docs. The measured numbers are printed
 * (`[docs-perf]`) so runs before and after a change can be compared.
 */
// Playwright's trace copies the whole page after every key, on the page's own thread.
test.use({ storageState: OWNER_STATE, trace: "off" })

interface CreatedDoc {
  readonly id: string
  readonly title: string
}

const words = (count: number) => {
  const lines: string[] = []
  for (let paragraph = 0; paragraph < count / 50; paragraph++) {
    if (paragraph % 10 === 0) lines.push(`## Section ${paragraph / 10 + 1}`, "")
    lines.push(
      Array.from({ length: 50 }, (_, word) => `word${(paragraph * 50 + word) % 997}`).join(" "),
      "",
    )
  }
  return lines.join("\n")
}

test("a key in a 5,000-word doc costs the editor under 50 ms on a slow phone", async ({ page }) => {
  test.setTimeout(180_000)
  const project = await api<{ id: string; slug: string }>(page.request, "POST", "/api/projects", {
    name: unique("Perf project"),
  })
  const doc = await api<CreatedDoc>(page.request, "POST", "/api/docs/import", {
    parentId: project.id,
    title: unique("Long doc"),
    markdown: words(5000),
  })
  await page.goto(`/p/${project.slug}/docs/${doc.id}`)
  const editor = page.locator(".ProseMirror").first()
  await expect(editor).toHaveAttribute("contenteditable", "true", {
    timeout: 30_000,
  })
  await expect(editor).toContainText("Section 10")
  await editor.getByText("Section 5", { exact: true }).click()
  await page.keyboard.press("End")
  // The first keys warm the editor up, and saving and the first sync settle before keys count.
  await page.keyboard.type(" so")
  await page.waitForTimeout(1000)
  const cdp = await page.context().newCDPSession(page)
  // Enough keys that the 95th percentile is not one stray pause of a busy machine.
  const typed = " typed while measuring the editor, sixty keys or so, at a pace"
  const editorCost = await typingCost(page, cdp, typed)
  // The same keys in a plain contenteditable holding the same text: what the browser alone costs.
  const blocks = words(5000)
    .split("\n")
    .filter((line) => line !== "")
  await focusPlainField(page, blocks, blocks.indexOf("## Section 5"))
  await page.keyboard.type(" so")
  await page.waitForTimeout(500)
  const plainCost = await typingCost(page, cdp, typed)
  const slow = (values: ReadonlyArray<number>, p: number) => percentile(values, p) * SLOWDOWN
  const own = slow(editorCost, 0.95) - slow(plainCost, 0.95)
  console.log(
    `[docs-perf] 5,000 words, a key's work at ${SLOWDOWN}x slower: ${editorCost.length} keys, median ${slow(editorCost, 0.5).toFixed(1)} ms, p95 ${slow(editorCost, 0.95).toFixed(1)} ms; plain contenteditable p95 ${slow(plainCost, 0.95).toFixed(1)} ms; editor's own p95 ${own.toFixed(1)} ms`,
  )
  expect(editorCost.length).toBeGreaterThan(50)
  expect(percentile(plainCost, 0.5)).toBeGreaterThan(0)
  expect(own).toBeLessThan(KEY_BUDGET_MS)
})

test("a doc opens quickly in a project with 1,000 docs", async ({ page }) => {
  test.setTimeout(300_000)
  const project = await api<{ id: string; slug: string }>(page.request, "POST", "/api/projects", {
    name: unique("Big project"),
  })
  const created: CreatedDoc[] = []
  for (let batch = 0; batch < 50; batch++) {
    const docs = await Promise.all(
      Array.from({ length: 20 }, (_, at) =>
        api<CreatedDoc>(page.request, "POST", "/api/docs", {
          parentId: project.id,
          title: `Doc ${String(batch * 20 + at).padStart(4, "0")}`,
        }),
      ),
    )
    created.push(...docs)
  }
  const first = created[0]
  if (first === undefined) throw new Error("no docs")
  await page.goto(`/p/${project.slug}/docs/${first.id}`)
  await expect(page.locator(".ProseMirror").first()).toHaveAttribute("contenteditable", "true", {
    timeout: 30_000,
  })

  const times: number[] = []
  for (const at of [10, 500, 999]) {
    const target = created[at]
    if (target === undefined) continue
    const started = Date.now()
    await page.goto(`/p/${project.slug}/docs/${target.id}`)
    await expect(page.locator(".ProseMirror").first()).toHaveAttribute("contenteditable", "true", {
      timeout: 30_000,
    })
    times.push(Date.now() - started)
  }
  const median = percentile(times, 0.5)
  console.log(`[docs-perf] open in 1,000 docs: ${times.join(", ")} ms (median ${median} ms)`)
  expect(median).toBeLessThan(5_000)
})
