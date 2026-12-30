import { expect, test, type Browser, type Page } from "@playwright/test"
import { api, BASE_URL, OWNER_STATE, paragraph, unique } from "./helpers.ts"

// Every time and every "today" is in the person's profile time zone, wherever the device is. A
// due date is a day: the same day for everyone. Measured just after midnight UTC, where Bahia
// (UTC−3) is still on the 27th and Tokyo (UTC+9) is already well into the 28th.

const NEAR_MIDNIGHT = new Date("2026-12-28T02:30:00Z")

interface Me {
  readonly timezone: string
}

const setZone = (page: Page, timezone: string) =>
  api<Me>(page.request, "PATCH", "/api/me/profile", { timezone })

/** The owner on a device whose clock is in `device`, at `now`. */
const device = async (browser: Browser, zone: string, now: Date | null = NEAR_MIDNIGHT) => {
  const context = await browser.newContext({
    baseURL: BASE_URL,
    storageState: OWNER_STATE,
    timezoneId: zone,
  })
  const page = await context.newPage()
  if (now !== null) await page.clock.setFixedTime(now)
  return { page, close: () => context.close() }
}

const clock = (at: Date, timeZone: string) =>
  new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone }).format(at)

test.describe.configure({ mode: "serial" })

let before: string
test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ baseURL: BASE_URL, storageState: OWNER_STATE })
  before = (await api<Me>(context.request, "GET", "/api/me")).timezone
  await context.close()
})
test.afterAll(async ({ browser }) => {
  const context = await browser.newContext({ baseURL: BASE_URL, storageState: OWNER_STATE })
  await api(context.request, "PATCH", "/api/me/profile", { timezone: before })
  await context.close()
})

test("a device in Bahia shows the Tokyo profile's day and times, and says so once", async ({
  page,
  browser,
}) => {
  await setZone(page, "Asia/Tokyo")
  const channel = await api<{ id: string }>(page.request, "POST", "/api/chat/channels", {
    name: unique("zones").toLowerCase().replaceAll(" ", "-"),
    kind: "public",
  })
  const message = await api<{ createdAt: string }>(
    page.request,
    "POST",
    `/api/chat/channels/${channel.id}/messages`,
    { body: paragraph("What time is it there?") },
  )

  const bahia = await device(browser, "America/Bahia")
  try {
    await bahia.page.goto("/")
    // Tokyo's Monday, not Bahia's Sunday.
    await expect(bahia.page.getByText("Monday, December 28")).toBeVisible()
    const notice = bahia.page.getByRole("region", { name: "Time zone" })
    // Both clocks in view, ending in its answers.
    await expect(
      notice.getByText(
        /^Times follow your profile's zone, Tokyo \(.+\)\. Switch to this device's zone, Bahia \(.+\)\?$/,
      ),
    ).toBeVisible()
    const box = await notice.boundingBox()
    expect(box?.height).toBeLessThan(48)

    // A message's time is Tokyo's.
    await bahia.page.goto(`/c/${channel.id}`)
    const row = bahia.page.locator("article").filter({ hasText: "What time is it there?" })
    await expect(row).toContainText(clock(new Date(message.createdAt), "Asia/Tokyo"))

    // Kept once, not asked again on this device.
    // From the keyboard: the line goes and the focus moves to the page's content, not the page.
    await notice.getByRole("button", { name: "No, keep Tokyo" }).focus()
    await bahia.page.keyboard.press("Enter")
    await expect(notice).toHaveCount(0)
    await expect(bahia.page.locator("#main")).toBeFocused()
    await bahia.page.reload()
    await expect(bahia.page.getByRole("region", { name: /^Messages in / })).toBeVisible()
    await expect(bahia.page.getByRole("region", { name: "Time zone" })).toHaveCount(0)
  } finally {
    await bahia.close()
  }
})

test("switching to the device's zone moves every time with it", async ({ page, browser }) => {
  await setZone(page, "Asia/Tokyo")
  const tokyo = await device(browser, "Asia/Tokyo")
  try {
    await tokyo.page.goto("/")
    // Same zone: nothing to say.
    await expect(tokyo.page.getByText("Monday, December 28")).toBeVisible()
    await expect(tokyo.page.getByRole("region", { name: "Time zone" })).toHaveCount(0)
  } finally {
    await tokyo.close()
  }
  const bahia = await device(browser, "America/Bahia")
  try {
    await bahia.page.goto("/")
    await bahia.page
      .getByRole("region", { name: "Time zone" })
      .getByRole("button", { name: "Yes, use Bahia" })
      .click()
    await expect(bahia.page.getByText("Sunday, December 27")).toBeVisible()
    expect((await api<Me>(page.request, "GET", "/api/me")).timezone).toBe("America/Bahia")
  } finally {
    await bahia.close()
  }
})

test("a due date is the same day for everyone; today follows the person's zone", async ({
  page,
  browser,
}) => {
  const project = await api<{ id: string; slug: string }>(page.request, "POST", "/api/projects", {
    name: unique("Due everywhere"),
  })
  const [board] = await api<ReadonlyArray<{ id: string }>>(
    page.request,
    "GET",
    `/api/projects/${project.id}/boards`,
  )
  // The server reads "today" on its own clock: the due day is Tokyo's real today.
  const dayIn = (timeZone: string) =>
    new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date())
  const due = dayIn("Asia/Tokyo")
  const written = new Intl.DateTimeFormat("en-US", {
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${due}T00:00:00Z`))
  const task = await api<{ number: number }>(
    page.request,
    "POST",
    `/api/boards/${board?.id}/tasks`,
    {
      title: unique("Due on Tokyo's today"),
      dueAt: `${due}T00:00:00.000Z`,
    },
  )
  for (const zone of ["America/Bahia", "Asia/Tokyo"]) {
    await setZone(page, zone)
    const there = await device(browser, zone, null)
    try {
      await there.page.goto(`/p/${project.slug}/t/${task.number}`)
      await expect(there.page.getByRole("textbox", { name: "Due date", exact: true })).toHaveValue(
        written,
      )
      // Due today in Tokyo; in Bahia only once Bahia's today is the same day.
      await there.page.goto(`/p/${project.slug}/board?due=today`)
      const card = there.page.getByText("Due on Tokyo's today", { exact: false })
      if (dayIn(zone) === due) await expect(card.first()).toBeVisible()
      else await expect(card).toHaveCount(0)
    } finally {
      await there.close()
    }
  }
})

test("joining through an invite keeps the browser's zone", async ({ page, browser }) => {
  const email = `${unique("zoned").replaceAll(" ", ".")}@e2e.test`
  const invite = await api<{ url: string }>(page.request, "POST", "/api/invites", {
    email,
    role: "member",
  })
  const context = await browser.newContext({ timezoneId: "Asia/Kolkata" })
  try {
    const guest = await context.newPage()
    await guest.goto(invite.url)
    // The browser's own name for it: Chromium still calls this one Asia/Calcutta.
    const zone = await guest.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone)
    await guest.getByLabel("Your name", { exact: true }).fill("Zoned Member")
    await guest.getByLabel("Password", { exact: true }).fill("a zoned password 123")
    await guest.getByRole("button", { name: "Create account and join", exact: true }).click()
    await expect(guest).toHaveURL(/^https?:\/\/[^/]+\/$/)
    const me = await api<Me>(context.request, "GET", `${BASE_URL}/api/me`)
    expect(me.timezone).toBe(zone)
    // Profile and device agree: nothing to say.
    await expect(guest.getByRole("region", { name: "Time zone" })).toHaveCount(0)
  } finally {
    await context.close()
  }
})
