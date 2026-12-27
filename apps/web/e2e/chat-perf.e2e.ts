import { expect, test } from "@playwright/test"
import { SQL } from "bun"
import { api, unique } from "./helpers.ts"

declare global {
  // The long tasks the page saw since they were last taken.
  var chatLongTasks: Array<number>
}

/** The longest freeze a person does not notice as one, on a machine doing nothing else (ms). */
const FREEZE_MS = 200
/**
 * How long a page may take to arrive. Not what is measured (the freezes are): a busy machine takes
 * longer, and the page is waited for, not judged by it.
 */
const ARRIVAL_MS = 60_000

/**
 * A channel of 10,000 messages at 4× CPU: opening it and reading far back never freezes the page
 * for longer than the approved board does in the same run. The conversation holds a run
 * of the history, not all of it, and draws only the rows in view.
 */
test("a channel of 10,000 messages opens and scrolls without long freezes at 4x CPU", async ({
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

  const cdp = await page.context().newCDPSession(page)
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 })
  await page.addInitScript(() => {
    const tasks: Array<number> = []
    globalThis.chatLongTasks = tasks
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) tasks.push(entry.duration)
    }).observe({ type: "longtask", buffered: true })
  })
  const longTasks = () =>
    page.evaluate(() => {
      const taken = globalThis.chatLongTasks.splice(0)
      return {
        count: taken.length,
        longest: Math.max(0, ...taken),
        total: taken.reduce((a, b) => a + b, 0),
      }
    })

  // The reference: the approved board, opened and scrolled the same way in the same run. A long
  // freeze on the board this minute is the machine's (its load, its speed), not the
  // conversation's: the conversation may take as long as the board, never more, and never more
  // than FREEZE_MS when the board is quicker.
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
  await longTasks()
  await page.goto(`/p/${project.slug}/board`)
  const column = page.getByRole("region", { name: "Backlog", exact: true })
  await expect(column.getByRole("button", { name: /^Reference \d+$/ }).first()).toBeInViewport({
    timeout: ARRIVAL_MS,
  })
  // What comes after the first paint (the rest of the page settling) is part of opening.
  await page.waitForTimeout(1000)
  const boardOpen = await longTasks()
  await column.hover()
  for (let turn = 0; turn < 12; turn += 1) {
    await page.mouse.wheel(0, turn < 6 ? 3000 : -3000)
    await page.waitForTimeout(100)
  }
  await page.waitForTimeout(500)
  const boardScroll = await longTasks()
  const openLimit = Math.max(FREEZE_MS, boardOpen.longest)
  const scrollLimit = Math.max(FREEZE_MS, boardScroll.longest)

  // Opening: from the address to the newest message on screen, and the page settling after.
  await page.goto("/projects")
  await longTasks()
  const opened = Date.now()
  await page.goto(`/c/${channel.id}`)
  const timeline = page.getByRole("region", { name: `Messages in #${name}`, exact: true })
  await expect(
    page.getByRole("article").filter({ hasText: `Long history ${TOTAL} ` }),
  ).toBeInViewport({ timeout: ARRIVAL_MS })
  const openMs = Date.now() - opened
  await page.waitForTimeout(1000)
  const open = await longTasks()

  // Reading back 1,000 messages with the wheel, page by page as they load.
  await timeline.hover()
  const scrolled = Date.now()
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
  await expect(async () => {
    await page.mouse.wheel(0, -3000)
    expect(await oldestDrawn()).toBeLessThanOrEqual(TOTAL - 1_000)
  }).toPass({ timeout: 120_000, intervals: [100] })
  const scrollMs = Date.now() - scrolled
  const scroll = await longTasks()

  // Back to the newest with End.
  await timeline.focus()
  const ended = Date.now()
  await page.keyboard.press("End")
  await expect(
    page.getByRole("article").filter({ hasText: `Long history ${TOTAL} ` }),
  ).toBeInViewport({ timeout: ARRIVAL_MS })
  const endMs = Date.now() - ended
  await page.waitForTimeout(500)
  const back = await longTasks()
  const domNodes = await page.evaluate(() => document.getElementsByTagName("*").length)

  const report = { boardOpen, boardScroll, openMs, open, scrollMs, scroll, endMs, back, domNodes }
  console.log(`chat-perf ${JSON.stringify(report)}`)
  test.info().annotations.push({ type: "chat-perf", description: JSON.stringify(report) })
  // No freeze longer than the board's, or than a person notices as one; the page stays small.
  expect(open.longest).toBeLessThanOrEqual(openLimit)
  expect(scroll.longest).toBeLessThanOrEqual(scrollLimit)
  expect(back.longest).toBeLessThanOrEqual(scrollLimit)
  expect(domNodes).toBeLessThan(6_000)
})
