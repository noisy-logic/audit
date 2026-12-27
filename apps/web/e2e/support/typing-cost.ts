/**
 * What a keystroke costs an editor: the page's main-thread CPU time per key, against the same keys
 * in a plain contenteditable holding the same text. Shared by the editor speed specs.
 */
import type { CDPSession, Page } from "@playwright/test"

/** How much slower than this machine the phone the budgets are for is. */
export const SLOWDOWN = 4
/** The most a keystroke may cost the editor on that phone, in ms. */
export const KEY_BUDGET_MS = 50

export const percentile = (values: ReadonlyArray<number>, p: number) => {
  const sorted = values.toSorted((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0
}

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
export const typingCost = async (page: Page, cdp: CDPSession, text: string): Promise<number[]> => {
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

/**
 * Puts a plain contenteditable holding `blocks`, one paragraph each, on the page and the caret at
 * the end of block `at`: the same keys typed there cost what the browser alone spends.
 */
export const focusPlainField = (page: Page, blocks: ReadonlyArray<string>, at: number) =>
  page.evaluate(
    ({ blocks, at }) => {
      const plain = document.createElement("div")
      plain.contentEditable = "true"
      plain.setAttribute("aria-label", "Plain text")
      for (const block of blocks)
        plain.append(Object.assign(document.createElement("p"), { textContent: block }))
      document.body.append(plain)
      plain.focus()
      const target = plain.children[at] ?? plain
      window.getSelection()?.collapse(target, target.childNodes.length)
    },
    { blocks, at },
  )
