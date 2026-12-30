import { expect, test, type CDPSession } from "@playwright/test"
import { SQL } from "bun"
import { api, unique } from "./helpers.ts"

// Playwright's trace copies the page after every wheel turn, on the page's own thread: it would
// be measured as the conversation's work.
test.use({ trace: "off" })

declare global {
  // Rows drawn since they were last counted: the board's cards, the conversation's messages.
  var drawnRows: { cards: number; messages: number }
}

/**
 * The longest task a person does not notice as a freeze on the phone this is for, four times
 * slower than this machine (200 ms there), in this machine's CPU time (ms).
 */
const FREEZE_CPU_MS = 75
/**
 * How much of the main thread a message drawn while reading back may cost, against a card drawn
 * while scrolling the board in the same run. Measured on a loaded machine: 0.53 to 0.60; with every
 * message drawn twice (a hidden copy laid out beside it), 0.80 to 0.88.
 */
const ROW_RATIO = 0.7
/**
 * How long a page may take to arrive. Not what is measured (the main thread's work is): a busy
 * machine takes longer, and the page is waited for, not judged by it.
 */
const ARRIVAL_MS = 60_000

/** A trace event of the timeline: `tdur` is the thread's own CPU time, in µs. */
interface TraceEvent {
  readonly name: string
  readonly ph: string
  readonly pid: number
  readonly tid: number
  readonly tdur?: number
  readonly args?: { readonly name?: string }
}

/**
 * The CPU time the page's main thread spends on its tasks while `work` runs: the longest task and
 * all of them, in ms. CPU time, not the clock: a busy machine takes the thread away more often but
 * does not make its work longer, so the numbers hold on a loaded machine (the clock's did not).
 */
const mainThreadWork = async (cdp: CDPSession, work: () => Promise<void>) => {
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
  await work()
  await cdp.send("Tracing.end")
  await complete.promise
  cdp.off("Tracing.dataCollected", collect)
  // Each renderer's main thread; the page's is the one that worked (the others are idle frames).
  const mains = events
    .filter((event) => event.ph === "M" && event.args?.name === "CrRendererMain")
    .map((thread) => {
      const runs = events.filter(
        (event) =>
          event.name === "RunTask" &&
          event.ph === "X" &&
          event.pid === thread.pid &&
          event.tid === thread.tid,
      )
      const tasks = runs.map((task) => (task.tdur ?? 0) / 1000)
      return {
        longest: Math.round(Math.max(0, ...tasks)),
        total: Math.round(tasks.reduce((sum, cpu) => sum + cpu, 0)),
      }
    })
  return mains.reduce((most, thread) => (thread.total > most.total ? thread : most), {
    longest: 0,
    total: 0,
  })
}

/**
 * A channel of 10,000 messages, weighed for a phone four times slower than this machine: opening it and reading far back never give the page's
 * main thread a task longer than the approved board's in the same run (or than a person notices),
 * and a message drawn costs about what a card does. The conversation holds a run of the history,
 * not all of it, and draws only the rows in view.
 */
test("a channel of 10,000 messages opens and scrolls without long freezes on a phone", async ({
  page,
}) => {
  test.setTimeout(300_000)
  const name = unique("ten thousand").toLowerCase().replaceAll(" ", "-")
  const channel = await api<{ id: string }>(page.request, "POST", "/api/chat/channels", {
    name,
    kind: "public",
  })
  const TOTAL = 10_000
  // Straight into the server's database, in one transaction: through the API the same history
  // took 13 minutes. Rows as posting writes them (an entity under the channel, then the message),
  // a minute apart so the history spans a week of day separators, all read by their author.
  const url = process.env.E2E_SERVER_DATABASE_URL
  if (url === undefined) throw new Error("E2E_SERVER_DATABASE_URL is required: run `bun run e2e`")
  const db = new SQL(url)
  try {
    await db.begin(async (tx) => {
      await tx`create temporary table seed on commit drop as
        select n, uuidv7(make_interval(mins => n - ${TOTAL}::int)) as id,
          'Long history ' || n || ' ' || repeat('lorem ipsum ', (n - 1) % 9) as text
        from generate_series(1, ${TOTAL}::int) as n`
      await tx`insert into entities (id, type, parent_id, search_text, created_by, created_at, updated_at)
        select seed.id, 'message', c.id, seed.text, c.created_by,
          now() + make_interval(mins => seed.n - ${TOTAL}::int), now() + make_interval(mins => seed.n - ${TOTAL}::int)
        from seed, channels c where c.id = ${channel.id}::uuid`
      await tx`insert into messages (id, channel_id, author_id, body, body_text)
        select seed.id, c.id, c.created_by,
          jsonb_build_object('type', 'doc', 'content', jsonb_build_array(jsonb_build_object(
            'type', 'paragraph', 'content', jsonb_build_array(jsonb_build_object('type', 'text', 'text', seed.text))))),
          seed.text
        from seed, channels c where c.id = ${channel.id}::uuid`
      await tx`update channel_members set last_read_message_id = (select id from seed where n = ${TOTAL}::int)
        where channel_id = ${channel.id}::uuid`
    })
  } finally {
    await db.close()
  }

  // No CPU throttling: Chrome counts the time it holds the thread back as the thread's own, and
  // the work is weighed here in this machine's time, against budgets for a four times slower phone.
  const cdp = await page.context().newCDPSession(page)
  await page.addInitScript(() => {
    const drawn = { cards: 0, messages: 0 }
    globalThis.drawnRows = drawn
    new MutationObserver((records) => {
      for (const record of records)
        for (const node of record.addedNodes) {
          if (!(node instanceof Element)) continue
          drawn.cards += node.querySelectorAll("[data-task-id]").length
          drawn.messages += node.querySelectorAll("article[data-message-id]").length
          if (node.matches("[data-task-id]")) drawn.cards++
          if (node.matches("article[data-message-id]")) drawn.messages++
        }
    }).observe(document, { childList: true, subtree: true })
  })
  const countDrawn = () =>
    page.evaluate(() => {
      const counted = { ...globalThis.drawnRows }
      globalThis.drawnRows.cards = 0
      globalThis.drawnRows.messages = 0
      return counted
    })

  // The reference: the approved board, opened and scrolled the same way in the same run.
  const project = await api<{ id: string; slug: string }>(page.request, "POST", "/api/projects", {
    name: unique("Chat perf reference"),
  })
  const [board] = await api<ReadonlyArray<{ id: string }>>(
    page.request,
    "GET",
    `/api/projects/${project.id}/boards`,
  )
  if (board === undefined) throw new Error("project has no board")
  const CARDS = 400
  for (let start = 0; start < CARDS; start += 25)
    await Promise.all(
      Array.from({ length: Math.min(25, CARDS - start) }, (_, index) =>
        api(page.request, "POST", `/api/boards/${board.id}/tasks`, {
          title: `Reference ${start + index}`,
        }),
      ),
    )
  await page.goto("/projects")
  const column = page.getByRole("region", { name: "Backlog", exact: true })
  const boardOpen = await mainThreadWork(cdp, async () => {
    await page.goto(`/p/${project.slug}/board`)
    await expect(column.getByRole("button", { name: /^Reference \d+$/ }).first()).toBeInViewport({
      timeout: ARRIVAL_MS,
    })
    // What comes after the first paint (the rest of the page settling) is part of opening.
    await page.waitForTimeout(1000)
  })
  await column.hover()
  await countDrawn()
  const boardScroll = await mainThreadWork(cdp, async () => {
    for (let turn = 0; turn < 12; turn += 1) {
      await page.mouse.wheel(0, turn < 6 ? 3000 : -3000)
      await page.waitForTimeout(100)
    }
    await page.waitForTimeout(500)
  })
  const { cards } = await countDrawn()
  const openLimit = Math.max(FREEZE_CPU_MS, boardOpen.longest)
  const scrollLimit = Math.max(FREEZE_CPU_MS, boardScroll.longest)

  // Opening: from the address to the newest message on screen, and the page settling after.
  await page.goto("/projects")
  const timeline = page.getByRole("region", { name: `Messages in #${name}`, exact: true })
  const newest = page.getByRole("article").filter({ hasText: `Long history ${TOTAL} ` })
  const opening = () =>
    mainThreadWork(cdp, async () => {
      await page.goto(`/c/${channel.id}`)
      await expect(newest).toBeInViewport({ timeout: ARRIVAL_MS })
      await page.waitForTimeout(1000)
    })
  // The better of two: what else the machine does makes a task longer, never shorter.
  const once = await opening()
  await page.goto("/projects")
  const again = await opening()
  const open = again.longest < once.longest ? again : once

  // Reading back 1,000 messages with the wheel, page by page as they load.
  await timeline.hover()
  await countDrawn()
  // By the oldest message drawn, not by one message being drawn when it is looked for: a page
  // that lands puts the view back where it was read, and the next turn of the wheel takes it to
  // the top of that page, so a given message is drawn only between two turns.
  const oldestDrawn = () =>
    timeline.evaluate((element) =>
      Math.min(
        ...[...element.querySelectorAll("article")].map((article) =>
          Number(/Long history (\d+)/.exec(article.textContent ?? "")?.[1] ?? Infinity),
        ),
      ),
    )
  const scroll = await mainThreadWork(cdp, async () => {
    await expect(async () => {
      await page.mouse.wheel(0, -3000)
      expect(await oldestDrawn()).toBeLessThanOrEqual(TOTAL - 1_000)
    }).toPass({ timeout: 120_000, intervals: [100] })
  })
  const { messages } = await countDrawn()

  // Back to the newest with End.
  await timeline.focus()
  const back = await mainThreadWork(cdp, async () => {
    await page.keyboard.press("End")
    await expect(newest).toBeInViewport({ timeout: ARRIVAL_MS })
    await page.waitForTimeout(500)
  })
  const domNodes = await page.evaluate(() => document.getElementsByTagName("*").length)

  const perCard = boardScroll.total / Math.max(1, cards)
  const perMessage = scroll.total / Math.max(1, messages)
  const report = {
    boardOpen,
    boardScroll: { ...boardScroll, cards, perCard: Number(perCard.toFixed(2)) },
    open,
    scroll: { ...scroll, messages, perMessage: Number(perMessage.toFixed(2)) },
    ratio: Number((perMessage / perCard).toFixed(2)),
    back,
    domNodes,
  }
  console.log(`chat-perf ${JSON.stringify(report)}`)
  test.info().annotations.push({ type: "chat-perf", description: JSON.stringify(report) })
  // No task longer than the board's, or than a person notices; a message costs about a card; the
  // page stays small.
  expect(open.longest).toBeLessThanOrEqual(openLimit)
  expect(scroll.longest).toBeLessThanOrEqual(scrollLimit)
  expect(back.longest).toBeLessThanOrEqual(scrollLimit)
  expect(perMessage).toBeLessThanOrEqual(ROW_RATIO * perCard)
  expect(domNodes).toBeLessThan(6_000)
})
