import { expect, test, type Page } from "@playwright/test"
import { OWNER_STATE, api, randomProjectKey, unique } from "./helpers.ts"

// A shared CI machine has slow minutes: the budget holds when one of three tries meets it.
test.describe.configure({ retries: 2 })

/**
 * Editing speed budgets: a keystroke in a 5,000-word doc reaches the screen quickly, and a doc
 * opens quickly from the tree of a project with 1,000 docs. The measured numbers are printed
 * (`[docs-perf]`) so runs before and after a change can be compared.
 */
test.use({ storageState: OWNER_STATE })

interface CreatedDoc {
  readonly id: string
  readonly title: string
}

const percentile = (values: ReadonlyArray<number>, p: number) => {
  const sorted = values.toSorted((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0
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
  await page.waitForTimeout(300)
  return page.evaluate((): number[] => {
    const samples: unknown = Reflect.get(window, "__typingSamples")
    return Array.isArray(samples) ? samples.filter((value) => typeof value === "number") : []
  })
}

test("typing in a 5,000-word doc stays fast", async ({ page }) => {
  test.setTimeout(180_000)
  const key = randomProjectKey()
  const project = await api<{ id: string }>(page.request, "POST", "/api/projects", {
    key,
    name: unique("Perf project"),
  })
  const doc = await api<CreatedDoc>(page.request, "POST", "/api/docs/import", {
    parentId: project.id,
    title: unique("Long doc"),
    markdown: words(5000),
  })
  await page.goto(`/p/${key}/docs/${doc.id}`)
  const editor = page.locator(".ProseMirror").first()
  await expect(editor).toHaveAttribute("contenteditable", "true", {
    timeout: 30_000,
  })
  await expect(editor).toContainText("Section 10")
  await editor.getByText("Section 5", { exact: true }).click()
  await page.keyboard.press("End")
  const samples = await typingLatency(page, " typed while measuring the editor")
  const median = percentile(samples, 0.5)
  const p95 = percentile(samples, 0.95)
  console.log(
    `[docs-perf] typing 5,000 words: median ${median.toFixed(1)} ms, p95 ${p95.toFixed(1)} ms`,
  )
  expect(samples.length).toBeGreaterThan(20)
  expect(p95).toBeLessThan(120)
})

test("a doc opens quickly in a project with 1,000 docs", async ({ page }) => {
  test.setTimeout(300_000)
  const key = randomProjectKey()
  const project = await api<{ id: string }>(page.request, "POST", "/api/projects", {
    key,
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
  await page.goto(`/p/${key}/docs/${first.id}`)
  await expect(page.locator(".ProseMirror").first()).toHaveAttribute("contenteditable", "true", {
    timeout: 30_000,
  })

  const times: number[] = []
  for (const at of [10, 500, 999]) {
    const target = created[at]
    if (target === undefined) continue
    const started = Date.now()
    await page.goto(`/p/${key}/docs/${target.id}`)
    await expect(page.locator(".ProseMirror").first()).toHaveAttribute("contenteditable", "true", {
      timeout: 30_000,
    })
    times.push(Date.now() - started)
  }
  const median = percentile(times, 0.5)
  console.log(`[docs-perf] open in 1,000 docs: ${times.join(", ")} ms (median ${median} ms)`)
  expect(median).toBeLessThan(5_000)
})
