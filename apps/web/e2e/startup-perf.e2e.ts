import { expect, test, type CDPSession, type Page } from "@playwright/test"
import { OWNER_STATE, api, unique } from "./helpers.ts"

// A shared CI machine has slow minutes: the budget holds when one of three tries meets it.
test.describe.configure({ retries: 2 })
// Playwright's trace copies the page after every change, on the page's own thread.
test.use({ storageState: OWNER_STATE, trace: "off", viewport: { width: 412, height: 915 } })

/**
 * What opening a screen costs the page's main thread until its content shows, with everything
 * cached (a screen opened again), weighed against a fixed piece of work run on the same thread
 * right after each load: a busy or slower machine makes both longer, the ratio stays. Each budget
 * is what the screen reached plus a tenth; a change that makes a screen start slower fails here
 * The numbers are printed (`[startup-perf]`) so runs before and after a change can be compared.
 * Opening a screen also asks the server for nothing twice.
 */
const BUDGETS: Readonly<Record<string, number>> = {
  home: 11.1,
  board: 12.8,
  task: 10.9,
  doc: 12.4,
  chat: 13,
}

/**
 * The most files of the API contract's groups (`api-*.js`, 14 in all) a screen loads: a page loads
 * only the groups it calls. The whole contract back in the start shows here, where the CPU above
 * moves less than a loaded machine does: imported with the app, it leaves no group file to load;
 * built group by group at start, it loads them all.
 */
const GROUP_FILES = 6

/** Loads of each screen measured; the median ratio counts. */
const LOADS = 5

/** A trace event of the timeline: `tdur` is the thread's own CPU time, in µs. */
interface TraceEvent {
  readonly name: string
  readonly ph: string
  readonly pid: number
  readonly tid: number
  readonly ts: number
  readonly tdur?: number
  readonly args?: { readonly name?: string }
}

/**
 * The CPU time the page's main thread spends on its tasks while `work` runs, up to the user timing
 * mark `until` when given, in ms. CPU time, not the clock: a busy machine takes the thread away
 * more often but does not make its work longer.
 */
const mainThreadCpu = async (cdp: CDPSession, work: () => Promise<void>, until?: string) => {
  const events: TraceEvent[] = []
  const collect = (data: { value: ReadonlyArray<Record<string, unknown>> }) =>
    events.push(...(data.value as unknown as ReadonlyArray<TraceEvent>))
  cdp.on("Tracing.dataCollected", collect)
  const complete = Promise.withResolvers<void>()
  cdp.once("Tracing.tracingComplete", () => complete.resolve())
  await cdp.send("Tracing.start", {
    categories: "devtools.timeline,disabled-by-default-devtools.timeline,blink.user_timing",
    transferMode: "ReportEvents",
  })
  await work()
  await cdp.send("Tracing.end")
  await complete.promise
  cdp.off("Tracing.dataCollected", collect)
  // Each renderer's main thread; the page's is the one that worked.
  const totals = events
    .filter((event) => event.ph === "M" && event.args?.name === "CrRendererMain")
    .map((thread) => {
      const mark =
        until === undefined
          ? undefined
          : events.find((event) => event.name === until && event.pid === thread.pid)
      return events
        .filter(
          (event) =>
            event.name === "RunTask" &&
            event.ph === "X" &&
            event.pid === thread.pid &&
            event.tid === thread.tid &&
            (mark === undefined || event.ts <= mark.ts),
        )
        .reduce((sum, task) => sum + (task.tdur ?? 0) / 1000, 0)
    })
  return Math.max(0, ...totals)
}

const median = (values: ReadonlyArray<number>) =>
  values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0

/**
 * The fixed piece of work: arithmetic over a small table, the same every run. It allocates
 * nothing, so how much garbage the page just left does not change its time.
 */
const fixedWork = () => {
  const table = new Int32Array(4096)
  let seed = 1
  for (let step = 0; step < 40_000_000; step++) {
    seed = (Math.imul(seed, 1_103_515_245) + 12_345) | 0
    table[seed & 4095] = (table[seed & 4095]! + step) | 0
  }
  return table[0]
}

/** Marks `content` on the page the first time `shown` holds, checked on every change. */
const markContent = (shown: string) => `(() => {
  const check = () => { try { if (${shown}) { performance.mark("content"); return true } } catch {} return false }
  document.addEventListener("DOMContentLoaded", () => {
    if (check()) return
    const watch = new MutationObserver(() => { if (check()) watch.disconnect() })
    watch.observe(document.body, { subtree: true, childList: true, characterData: true })
  })
})()`

interface Screen {
  readonly name: string
  readonly url: string
  /** A script expression that holds once the screen's content shows. */
  readonly shown: string
}

/**
 * Opens `screen` in a new tab of the warmed context: its CPU until content in units of the fixed
 * work, run on the tab's thread once it settled, and its reads.
 */
const openOnce = async (page: Page, screen: Screen) => {
  const tab = await page.context().newPage()
  await tab.addInitScript(markContent(screen.shown))
  const reads: string[] = []
  const groups = new Set<string>()
  tab.on("request", (request) => {
    const url = new URL(request.url())
    if (/\/assets\/api-[^/]+\.js$/.test(url.pathname)) groups.add(url.pathname)
    // Core's own reads only: a component another spec turned on reads as its author chose.
    if (
      request.method() === "GET" &&
      url.pathname.startsWith("/api/") &&
      !url.pathname.startsWith("/api/components/")
    )
      reads.push(url.pathname + url.search)
  })
  const cdp = await tab.context().newCDPSession(tab)
  const cpu = await mainThreadCpu(
    cdp,
    async () => {
      await tab.goto(screen.url)
      await tab.waitForFunction(() => performance.getEntriesByName("content").length > 0, null, {
        timeout: 60_000,
        polling: 100,
      })
    },
    "content",
  )
  // What the page reads as it settles counts too.
  await tab.waitForTimeout(3000)
  const unit = await mainThreadCpu(cdp, async () => {
    await tab.evaluate(fixedWork)
  })
  await tab.close()
  return { cpu, unit, reads, groups: groups.size }
}

test("screens open on little main-thread work, asking for nothing twice", async ({ page }) => {
  test.setTimeout(600_000)
  const me = await api<{ userId: string }>(page.request, "GET", "/api/me")
  const project = await api<{ id: string; slug: string }>(page.request, "POST", "/api/projects", {
    name: unique("Startup"),
  })
  const board = await api<{ view: { boardId: string } }>(
    page.request,
    "GET",
    `/api/projects/at/${project.slug}/board`,
  )
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString()
  for (let index = 1; index <= 12; index++) {
    await api(page.request, "POST", `/api/boards/${board.view.boardId}/tasks`, {
      title: `Startup task ${index}`,
      assignees: [me.userId],
      dueAt: tomorrow,
    })
  }
  const doc = await api<{ id: string }>(page.request, "POST", "/api/docs/import", {
    parentId: project.id,
    title: unique("Startup doc"),
    markdown: Array.from(
      { length: 40 },
      (_, index) =>
        `## Part ${index + 1}\n\nStartup text of part ${index + 1}, a few words long.\n`,
    ).join("\n"),
  })
  const channel = await api<{ id: string }>(page.request, "POST", "/api/chat/channels", {
    name: unique("startup").toLowerCase().replaceAll(" ", "-"),
    kind: "public",
  })
  for (let index = 1; index <= 30; index++) {
    const text = `Startup message ${index}, long enough to wrap on a phone now and then.`
    await api(page.request, "POST", `/api/chat/channels/${channel.id}/messages`, {
      body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] },
    })
  }
  const screens: ReadonlyArray<Screen> = [
    {
      name: "home",
      url: "/",
      // Any task: older data of the same account can fill home's lists before this project's.
      shown: `!!document.querySelector('main a[href^="/p/"][href*="/t/"]')`,
    },
    {
      name: "board",
      url: `/p/${project.slug}/board`,
      shown: "!!document.querySelector('[data-card-title]')",
    },
    {
      name: "task",
      url: `/p/${project.slug}/t/1`,
      shown: `(document.querySelector('main')?.textContent ?? '').includes('Comments') && !!document.querySelector('main textarea')`,
    },
    {
      name: "doc",
      url: `/p/${project.slug}/docs/${doc.id}`,
      shown: `(document.querySelector('[data-doc-scroll]')?.textContent ?? '').includes('Startup text of part 3')`,
    },
    {
      name: "chat",
      url: `/c/${channel.id}`,
      shown: "!!document.querySelector('[data-message-id]')",
    },
  ]

  // The boot script reads ahead only for someone this browser remembers signed in.
  await page.goto("/")
  await expect(page.getByRole("main")).toBeVisible()
  const measured: Record<string, { cpu: number[]; ratio: number[]; groups: number[] }> = {}
  const twice: string[] = []
  for (const screen of screens) {
    // Once to cache its code and the server's warm paths.
    await openOnce(page, screen)
    for (let load = 0; load < LOADS; load++) {
      const { cpu, unit, reads, groups } = await openOnce(page, screen)
      expect(unit).toBeGreaterThan(0)
      const entry = (measured[screen.name] ??= { cpu: [], ratio: [], groups: [] })
      entry.cpu.push(cpu)
      entry.ratio.push(cpu / unit)
      entry.groups.push(groups)
      const seen = new Set<string>()
      for (const read of reads) {
        if (seen.has(read)) twice.push(`${screen.name}: ${read}`)
        seen.add(read)
      }
    }
  }
  const report = screens.map((screen) => ({
    name: screen.name,
    cpu: median(measured[screen.name]?.cpu ?? []),
    ratio: median(measured[screen.name]?.ratio ?? []),
    groups: measured[screen.name]?.groups ?? [],
  }))
  console.log(
    `[startup-perf] ${report
      .map(
        (entry) =>
          `${entry.name} ${entry.cpu.toFixed(0)} ms (${entry.ratio.toFixed(2)}), ${Math.max(...entry.groups)} groups`,
      )
      .join(", ")}`,
  )
  expect([...new Set(twice)]).toEqual([])
  for (const entry of report) {
    expect(Math.min(...entry.groups), `${entry.name}, API group files`).toBeGreaterThan(0)
    expect(Math.max(...entry.groups), `${entry.name}, API group files`).toBeLessThanOrEqual(
      GROUP_FILES,
    )
    expect(entry.ratio, `${entry.name}, in units of the fixed work`).toBeLessThan(
      BUDGETS[entry.name] ?? 0,
    )
  }
})
