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

/** What the main thread did between one input event and the next. */
export interface InputCost {
  /** Its own CPU time, in ms. */
  readonly cpu: number
  /** Animation frames it ran. */
  readonly frames: number
}

/**
 * Runs `act` and returns, for each `eventType` event it dispatched (`keydown`, `mousemove`,
 * `wheel`), the CPU time the page's main thread spent from that event to the next (or `tailMs`
 * after the last), and the animation frames in that time. CPU time, not the clock: a busy machine
 * takes the thread away more often but does not make its work longer, so the number holds on a
 * loaded machine.
 */
export const inputCost = async (
  cdp: CDPSession,
  act: () => Promise<void>,
  eventType: string,
  tailMs: number,
): Promise<InputCost[]> => {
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
  await act()
  await cdp.send("Tracing.end")
  await complete.promise
  cdp.off("Tracing.dataCollected", collect)
  const inputs = events
    .filter((event) => event.name === "EventDispatch" && event.args?.data?.type === eventType)
    .toSorted((a, b) => a.ts - b.ts)
  const main = inputs[0]
  if (main === undefined) return []
  const onMain = (event: TraceEvent) =>
    event.ph === "X" && event.pid === main.pid && event.tid === main.tid
  const tasks = events.filter((event) => event.name === "RunTask" && onMain(event))
  const frames = events.filter((event) => event.name === "FireAnimationFrame" && onMain(event))
  return inputs.map((input, index) => {
    const end = inputs[index + 1]?.ts ?? input.ts + tailMs * 1000
    const within = (event: TraceEvent) => event.ts >= input.ts - 1000 && event.ts < end - 1000
    return {
      cpu: tasks.filter(within).reduce((sum, task) => sum + (task.tdur ?? 0), 0) / 1000,
      frames: frames.filter(within).length,
    }
  })
}

/**
 * Types `text` at a person's pace and returns, for each key, the CPU time the page's main thread
 * spent from that key to the next (handling it, then style, layout and paint), in ms.
 */
export const typingCost = async (page: Page, cdp: CDPSession, text: string): Promise<number[]> =>
  (
    await inputCost(
      cdp,
      async () => {
        for (const char of text) {
          await page.keyboard.type(char)
          await page.waitForTimeout(KEY_INTERVAL_MS)
        }
      },
      "keydown",
      KEY_INTERVAL_MS,
    )
  ).map((cost) => cost.cpu)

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
