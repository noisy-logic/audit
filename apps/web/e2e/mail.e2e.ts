/**
 * Mail end to end: the owner installs the Mail component, connects an account on loopback IMAP and
 * SMTP servers this spec starts (`support/mail-servers.ts`, in a Bun process), reads, replies with an attachment (checked as the SMTP server got
 * it), stars, moves, searches, sees a send whose fate is unknown explained, and removes the
 * account. Axe checks each page in light and dark and at phone width.
 *
 * The host refuses mail servers on loopback by design. `bun run e2e` builds this run's Mail package
 * with the test seam of `components/mail/test/server.test.ts` (see `buildMail` in scripts/e2e.ts):
 * it sends `imap.mail.test` and `smtp.mail.test` to the ports those servers write to
 * `E2E_MAIL_PORTS_FILE`. Shipped packages have no such seam.
 *
 * `E2E_SHOTS_DIR` saves screenshots there, light and dark, at 1440 and 390 px.
 */
import AxeBuilder from "@axe-core/playwright"
import { expect, test, type Page } from "@playwright/test"
import { type ChildProcess, spawn } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { OWNER } from "./helpers.ts"

const SHOTS = process.env.E2E_SHOTS_DIR ?? ""
const PORTS_FILE = process.env.E2E_MAIL_PORTS_FILE ?? ""

/** The mailbox on the spec's IMAP server (see `support/mail-servers.ts`). */
const USER = "alice@mail.test"
const MAIL_PASSWORD = "correct horse battery staple"

let servers: ChildProcess | undefined
let control = ""

interface SmtpMessage {
  readonly to: ReadonlyArray<string>
  readonly raw: string
}

/** What the SMTP server took so far. */
const received = async (): Promise<ReadonlyArray<SmtpMessage>> =>
  (await fetch(`${control}/received`)).json() as Promise<ReadonlyArray<SmtpMessage>>

/** Saves `name` light and dark at desktop and phone width, then restores the page as it was. */
const shoot = async (page: Page, name: string) => {
  if (SHOTS === "") return
  mkdirSync(SHOTS, { recursive: true })
  const size = page.viewportSize() ?? { width: 1440, height: 900 }
  for (const width of [1440, 390]) {
    for (const scheme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
      await page.emulateMedia({ colorScheme: scheme })
      await page.waitForTimeout(300)
      await page.screenshot({ path: join(SHOTS, `${name}-${scheme}-${width}.png`) })
    }
  }
  await page.setViewportSize(size)
  await page.emulateMedia({ colorScheme: "light" })
}

/** No serious or critical axe violation, in light and dark, at desktop and phone width. */
const expectAccessible = async (page: Page) => {
  const size = page.viewportSize() ?? { width: 1440, height: 900 }
  for (const width of [1440, 390]) {
    for (const scheme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
      await page.emulateMedia({ colorScheme: scheme })
      await page.waitForTimeout(200)
      // The message frame holds what the sender wrote, and runs no script, so axe cannot enter it:
      // the page alone is checked (legacy mode, which stays out of frames), the frame element too.
      const results = await new AxeBuilder({ page })
        .include("main")
        .setLegacyMode(true)
        .options({ iframes: false })
        .analyze()
      const blocking = results.violations
        .filter((violation) => violation.impact === "serious" || violation.impact === "critical")
        .map((violation) => ({
          id: violation.id,
          scheme,
          width,
          targets: violation.nodes.map((node) => node.target),
        }))
      expect(blocking).toEqual([])
    }
  }
  await page.setViewportSize(size)
  await page.emulateMedia({ colorScheme: "light" })
}

const row = (page: Page, text: string) =>
  page.getByRole("listitem").filter({ hasText: text }).first()

test.describe.configure({ mode: "serial" })

test.beforeAll(async () => {
  expect(PORTS_FILE, "run this spec with `bun run e2e`").not.toBe("")
  rmSync(PORTS_FILE, { force: true })
  servers = spawn("bun", ["e2e/support/mail-servers.ts", PORTS_FILE], { stdio: "inherit" })
  await expect.poll(() => existsSync(PORTS_FILE), { timeout: 30_000 }).toBe(true)
  const ports = JSON.parse(readFileSync(PORTS_FILE, "utf8")) as { control: number }
  control = `http://127.0.0.1:${ports.control}`
})

test.afterAll(() => {
  servers?.kill("SIGTERM")
})

test("the owner installs Mail", async ({ page }) => {
  await page.goto("/admin/components")
  const bundle = page
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { name: "Mail", exact: true }) })
  await bundle.getByRole("button", { name: "Install" }).click()
  const dialog = page.getByRole("dialog", { name: "Install Mail 0.1.0" })
  await dialog.getByLabel("Your password").fill(OWNER.password)
  await dialog.getByRole("button", { name: "Install" }).click()
  await expect(dialog).toBeHidden()
  await expect(
    page
      .getByRole("table", { name: "Installed components" })
      .getByRole("row")
      .filter({ has: page.getByRole("cell", { name: "Mail", exact: true }) })
      .getByText("Running"),
  ).toBeVisible()
})

test("a first visit leads to connecting an account, and a wrong password is explained", async ({
  page,
}) => {
  await page.goto("/x/mail")
  await expect(page).toHaveURL(/\/x\/mail\/accounts$/)
  await expect(page.getByText("Connect your mailbox")).toBeVisible()
  await shoot(page, "first-run")
  await expectAccessible(page)
  // Laid out like the app's settings pages: one gap under the header, fields as wide as an address.
  const header = await page.getByRole("heading", { level: 1 }).boundingBox()
  const card = await page.getByRole("region", { name: "Connect your mailbox" }).boundingBox()
  expect((card?.y ?? 0) - ((header?.y ?? 0) + (header?.height ?? 0))).toBeLessThanOrEqual(25)
  expect((await page.getByLabel("Email address").boundingBox())?.width).toBeLessThanOrEqual(385)

  await page.getByLabel("Email address").fill(USER)
  await page.getByLabel("Password", { exact: true }).fill("not the password")
  // mail.test has no known settings: the servers are asked for.
  await expect(page.getByText("No settings known for mail.test")).toBeVisible({ timeout: 15_000 })
  await page.getByLabel("Incoming (IMAP) server").fill("imap.mail.test")
  await page.getByLabel("Outgoing (SMTP) server").fill("smtp.mail.test")
  await page.getByRole("button", { name: "Connect" }).click()
  await expect(
    page.getByText("The server refused the address or password. Check them and try again."),
  ).toBeVisible({ timeout: 30_000 })
  await shoot(page, "connect-error")

  await page.getByLabel("Password", { exact: true }).fill(MAIL_PASSWORD)
  await page.getByRole("button", { name: "Connect" }).click()
  await expect(page).toHaveURL(/\/x\/mail$/, { timeout: 30_000 })
})

test("reads a conversation and replies with an attachment", async ({ page }) => {
  await page.goto("/x/mail")
  const list = page.getByRole("list", { name: "Inbox" })
  await expect(list).toBeVisible({ timeout: 30_000 })
  await expect(row(page, "Hello pineapple")).toBeVisible({ timeout: 30_000 })
  // The navigation badge counts unread inbox mail.
  await expect(
    page
      .getByRole("navigation", { name: "Primary", exact: true })
      .getByRole("link", { name: /^Mail/ }),
  ).toContainText(/\d/)

  await row(page, "Hello pineapple").getByRole("button").nth(0).click()
  const body = page.frameLocator('iframe[title="Message text"]')
  await expect(body.getByText("First draft of the pineapple plan")).toBeVisible()
  await shoot(page, "list-with-message")
  await expectAccessible(page)

  await row(page, "Q1 roadmap review").getByRole("button").nth(0).click()
  await expect(page.getByRole("heading", { name: /Q1 roadmap review/, level: 2 })).toBeVisible()
  await expect(
    page.getByRole("list", { name: "Messages in this conversation" }).getByRole("listitem"),
  ).toHaveCount(2)
  await shoot(page, "conversation")

  await row(page, "Hello pineapple").getByRole("button").nth(0).click()
  await page
    .getByRole("toolbar", { name: "Message actions" })
    .getByRole("button", { name: "Reply", exact: true })
    .click()
  const composer = page.getByRole("region", { name: "New message window" })
  await expect(composer).toBeVisible()
  await composer.getByRole("textbox", { name: "Message" }).press("Control+Home")
  await composer
    .getByRole("textbox", { name: "Message" })
    .pressSequentially("Looks good. My notes are attached.")
  await composer.locator('input[type="file"]').setInputFiles({
    name: "pineapple-notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("1. Ripe ones only\n2. Ask Priya about the budget\n"),
  })
  await expect(composer.getByText("pineapple-notes.txt")).toBeVisible()
  await expect(composer.getByText("Saved", { exact: true })).toBeVisible({ timeout: 10_000 })
  await shoot(page, "composer")
  await expectAccessible(page)
  await composer.getByRole("button", { name: "Send", exact: true }).click()
  await expect(composer).toBeHidden()

  await expect.poll(async () => (await received()).length, { timeout: 60_000 }).toBe(1)
  const [sent] = await received()
  if (sent === undefined) throw new Error("nothing was sent")
  expect(sent.to).toEqual(["bob@example.org"])
  expect(sent.raw).toContain("Subject: Re: Hello pineapple")
  expect(sent.raw).toContain("In-Reply-To: <hello@example.org>")
  expect(sent.raw).toContain("Looks good. My notes are attached.")
  expect(sent.raw).toMatch(/Content-Disposition: attachment; filename="?pineapple-notes\.txt/)
})

test("hostile mail runs nothing, loads nothing and shows as text", async ({ page }) => {
  const dialogs: Array<string> = []
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.message())
    void dialog.dismiss()
  })
  await page.goto("/x/mail")
  const hostile = row(page, "Invoice overdue")
  await expect(hostile).toBeVisible({ timeout: 30_000 })
  // The subject and the sender's name are text, not markup.
  await expect(hostile).toContainText("<img src=x onerror=parent.__xss=1>")
  await hostile.getByRole("button").nth(0).click()
  const body = page.frameLocator('iframe[title="Message text"]')
  await expect(body.getByText("Your invoice is overdue.")).toBeVisible()
  const frame = page.locator('iframe[title="Message text"]')
  expect((await frame.getAttribute("sandbox"))?.split(" ").toSorted()).toEqual([
    "allow-popups",
    "allow-popups-to-escape-sandbox",
    "allow-same-origin",
  ])
  expect(await frame.getAttribute("srcdoc")).toBeNull()
  const found = await page.evaluate(() => {
    const doc = document.querySelector<HTMLIFrameElement>(
      'iframe[title="Message text"]',
    )!.contentDocument!
    return {
      xss: "__xss" in window,
      dangerous: doc.querySelectorAll(
        "script, iframe, object, embed, form, input, meta[http-equiv=refresh i], base, svg [onload]",
      ).length,
      handlers: [...doc.querySelectorAll("*")].filter((element) =>
        [...element.attributes].some((attribute) => attribute.name.startsWith("on")),
      ).length,
      javascriptLinks: doc.querySelectorAll('a[href^="javascript" i]').length,
    }
  })
  expect(found).toEqual({ xss: false, dangerous: 0, handlers: 0, javascriptLinks: 0 })
  // A link whose text names another site says where it really goes.
  await body.getByText("https://bank.example/login").hover()
  await expect(
    page.getByText(/Careful: this link opens https:\/\/evil\.example\/login/),
  ).toBeVisible()
  expect(dialogs).toEqual([])
})

test("stars, moves and searches", async ({ page }) => {
  await page.goto("/x/mail")
  await expect(row(page, "Quarterly report")).toBeVisible({ timeout: 30_000 })
  const star = row(page, "Quarterly report").getByRole("button", { name: "Star", exact: true })
  await star.click()
  await expect(star).toHaveAttribute("aria-pressed", "true")
  await page.reload()
  await expect(
    row(page, "Quarterly report").getByRole("button", { name: "Star", exact: true }),
  ).toHaveAttribute("aria-pressed", "true", { timeout: 30_000 })

  await row(page, "Lunch on Thursday?").getByRole("checkbox").click()
  const selection = page.getByRole("toolbar", { name: "Actions on selected messages" })
  await selection.getByRole("button", { name: "Move to…" }).click()
  await page.getByRole("menuitem", { name: "Projects" }).click()
  await expect(row(page, "Lunch on Thursday?")).toBeHidden()
  await page
    .getByRole("navigation", { name: "Folders" })
    .getByRole("button", { name: /^Projects/ })
    .click()
  await expect(row(page, "Lunch on Thursday?")).toBeVisible({ timeout: 30_000 })

  await page.getByRole("searchbox", { name: "Search mail" }).fill("pineapple")
  await page.getByRole("searchbox", { name: "Search mail" }).press("Enter")
  const results = page.getByRole("list", { name: "Search results" })
  await expect(results.getByText("Hello pineapple").first()).toBeVisible()
})

test("a send whose fate is unknown is explained", async ({ page }) => {
  await page.goto("/x/mail")
  await expect(row(page, "Hello pineapple")).toBeVisible({ timeout: 30_000 })
  await page.getByRole("button", { name: "Compose" }).click()
  const composer = page.getByRole("region", { name: "New message window" })
  await composer.getByRole("combobox", { name: "To" }).fill("carol@example.org")
  await composer.getByRole("combobox", { name: "To" }).press("Enter")
  await composer.getByRole("textbox", { name: "Subject" }).fill("Signed contract")
  await composer.getByRole("textbox", { name: "Message" }).fill("Here it is, signed.")
  await fetch(`${control}/drop-next`, { method: "POST" })
  await composer.getByRole("button", { name: "Send", exact: true }).click()
  await expect(composer).toBeHidden()

  await page
    .getByRole("navigation", { name: "Folders" })
    .getByRole("button", { name: /Drafts and outbox/ })
    .click()
  const entry = page.getByRole("button", { name: /Signed contract/ })
  await expect(entry.getByText("Check Sent")).toBeVisible({ timeout: 60_000 })
  await entry.click()
  await expect(page.getByText("This message may or may not have been sent")).toBeVisible()
  await shoot(page, "send-unknown")
})

test("the account is removed after a plain explanation", async ({ page }) => {
  await page.goto("/x/mail/accounts")
  await expect(page.getByRole("heading", { name: USER })).toBeVisible()
  await shoot(page, "accounts")
  await expectAccessible(page)
  await page.getByRole("button", { name: "Remove account" }).click()
  const dialog = page.getByRole("alertdialog")
  await expect(dialog.getByText(/Your mailbox at your provider is not touched/)).toBeVisible()
  await dialog.getByRole("button", { name: "Remove account" }).click()
  await expect(page.getByText("Connect your mailbox")).toBeVisible()
})
