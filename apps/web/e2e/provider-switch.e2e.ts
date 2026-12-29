/**
 * The owner switches the workspace's sign-in to another provider through the page, the whole way:
 * settings, connection check, a test sign-in with their own account, who would match, the switch,
 * and signing in through the new provider, back on the page they left. Once for a provider with a
 * form (the bundled password-service component against its example service) and once for one that
 * redirects (the OpenID Connect component against the test issuer), whose test comes back from
 * the issuer to the page. Each on a server of its own (`support/switch-lab.ts`), signed out first.
 *
 * `E2E_SHOTS_DIR` saves screenshots of the steps there.
 */
import { type ChildProcess, spawn } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, type Page, test } from "@playwright/test"

interface Lab {
  readonly control: string
  readonly appPassword: string
  readonly theirPassword: string
  readonly password: {
    origin: string
    people: { owner: string; member: string }
    baseUrl: string
    secret: string
  }
  readonly oidc: {
    origin: string
    people: { owner: string; member: string }
    issuer: string
    clientId: string
    clientSecret: string
  }
}

const INFO_FILE = join(tmpdir(), `audit-e2e-switch-lab-${process.pid}.json`)
const SHOTS = process.env.E2E_SHOTS_DIR ?? ""
let lab: Lab
let servers: ChildProcess | undefined

test.use({ storageState: { cookies: [], origins: [] } })
test.describe.configure({ mode: "serial" })

test.beforeAll(async () => {
  test.setTimeout(180_000)
  rmSync(INFO_FILE, { force: true })
  servers = spawn("bun", ["e2e/support/switch-lab.ts", INFO_FILE], {
    stdio: "inherit",
    env: {
      ...process.env,
      TEST_DATABASE_URL:
        process.env.E2E_DATABASE_URL ?? "postgres://audit:audit@127.0.0.1:5432/audit",
    },
  })
  let ended = false
  servers.once("exit", () => (ended = true))
  await expect.poll(() => ended || existsSync(INFO_FILE), { timeout: 150_000 }).toBe(true)
  if (ended) throw new Error("the lab did not start: its output says why")
  lab = JSON.parse(readFileSync(INFO_FILE, "utf8")) as Lab
})

test.afterAll(() => {
  servers?.kill("SIGTERM")
  rmSync(INFO_FILE, { force: true })
})

const shoot = async (page: Page, name: string) => {
  if (SHOTS === "") return
  mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true })
}

/** Fills the mail-and-password sign-in form and sends it. */
const signIn = async (page: Page, email: string, password: string) => {
  await page.getByLabel("Email", { exact: true }).fill(email)
  await page.getByLabel("Password", { exact: true }).fill(password)
  await page.getByRole("button", { name: "Sign in", exact: true }).click()
}

/** Answers "Confirm it is you" with the owner's password at the built-in provider. */
const confirmIdentity = async (page: Page) => {
  const dialog = page.getByRole("dialog", { name: "Confirm it is you" })
  await dialog.getByRole("textbox", { name: "Password", exact: true }).fill(lab.appPassword)
  await dialog.getByRole("button", { name: "Confirm", exact: true }).click()
  await expect(dialog).toBeHidden()
}

const section = (page: Page, name: string) =>
  page.locator("section").filter({ has: page.getByRole("heading", { name, exact: true }) })

/** The owner signs in with the built-in provider and opens the provider's settings. */
const openProvider = async (page: Page, origin: string, owner: string, label: string) => {
  await page.goto(`${origin}/sign-in`)
  await signIn(page, owner, lab.appPassword)
  await expect(page).not.toHaveURL(/\/sign-in/)
  await page.goto(`${origin}/admin/security`)
  await page.getByText(label, { exact: true }).click()
  await expect(page.getByRole("heading", { name: `Settings of ${label}` })).toBeVisible()
}

const saveSettings = async (page: Page) => {
  await page.getByRole("button", { name: "Save provider settings" }).click()
  await confirmIdentity(page)
  await expect(page.getByText("Provider settings saved")).toBeVisible()
}

/** Switches after the confirmation; the session ends and the sign-in page comes, to come back. */
const switchTo = async (page: Page, origin: string, label: string) => {
  const switchSection = section(page, `Switch to ${label}`)
  await expect(switchSection.getByText("Before you can switch:")).toBeHidden()
  await switchSection.getByRole("button", { name: "Switch", exact: true }).click()
  const confirm = page.getByRole("alertdialog", { name: `Switch sign-in to ${label}?` })
  await confirm.getByRole("button", { name: "Switch", exact: true }).click()
  await confirmIdentity(page)
  await expect(page).toHaveURL(
    `${origin}/sign-in?redirect=${encodeURIComponent("/admin/security")}`,
  )
}

test("the owner switches to a provider with a form, tested first", async ({ page }) => {
  const label = "Your company's password service"
  const { origin, people } = lab.password
  await openProvider(page, origin, people.owner, label)
  const switchSection = section(page, `Switch to ${label}`)
  const switchButton = switchSection.getByRole("button", { name: "Switch", exact: true })
  // Nothing saved yet: the provider refuses empty settings, and the page says what is missing.
  await expect(switchSection.getByText("Before you can switch:")).toBeVisible()
  await expect(switchButton).toBeDisabled()

  await page.getByLabel("Address of the service").fill(lab.password.baseUrl)
  await page.getByLabel("Shared secret").fill(lab.password.secret)
  await expect(switchSection.getByText("Save the settings above.")).toBeVisible()
  await saveSettings(page)
  await expect(switchSection.getByText("Sign in as a test with your own account.")).toBeVisible()
  await expect(switchSection.getByText("Run the report of who would match.")).toBeVisible()

  await page.getByRole("button", { name: "Check connection" }).click()
  await expect(page.getByText("Every check passed.")).toBeVisible()

  // A wrong password is refused in words; their own one passes and counts for 15 minutes.
  await page.getByLabel(`Your email at ${label}`).fill(people.owner)
  await page.getByLabel(`Your password at ${label}`).fill("not their password")
  await page.getByRole("button", { name: "Sign in as a test" }).click()
  await expect(page.getByText("The provider refused this email and password.")).toBeVisible()
  await page.getByLabel(`Your email at ${label}`).fill(people.owner)
  await page.getByLabel(`Your password at ${label}`).fill(lab.theirPassword)
  await page.getByRole("button", { name: "Sign in as a test" }).click()
  await expect(
    page.getByText("Signed in as you. The test counts for 15 more minutes."),
  ).toBeVisible()
  // The report comes with the test: the member links by their verified address.
  const matches = page.getByRole("table", { name: "Who would match" })
  await expect(matches.getByRole("row").filter({ hasText: people.member })).toContainText(
    /Links by verified email|Cannot tell/,
  )
  await expect(switchButton).toBeEnabled()
  await shoot(page, "switch-form-ready")

  await switchTo(page, origin, label)
  // Signing in now goes through their service, with their password, and back to the page.
  await signIn(page, people.owner, lab.theirPassword)
  await expect(page).toHaveURL(`${origin}/admin/security`)
  await expect(page.getByText(`${label} · In use`)).toBeVisible()
})

test("the owner switches to a provider that redirects, the test coming back from it", async ({
  page,
}) => {
  const label = "OpenID Connect"
  const { origin, people } = lab.oidc
  const atIssuer = (email: string) =>
    fetch(`${lab.control}/oidc/sign-in`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email }),
    })
  await openProvider(page, origin, people.owner, label)
  await page.getByLabel("Issuer").fill(lab.oidc.issuer)
  await page.getByLabel("Client id").fill(lab.oidc.clientId)
  await page.getByLabel("Client secret").fill(lab.oidc.clientSecret)
  await page.getByLabel("Button", { exact: true }).fill("Sign in with Acme")
  await saveSettings(page)
  await expect(page.getByText(/Give the provider this return address: http/)).toBeVisible()

  // Signed in at the issuer as someone else: the test comes back refused, and says why.
  await atIssuer(people.member)
  await page.getByRole("button", { name: `Sign in at ${label} as a test` }).click()
  await expect(page).toHaveURL(`${origin}/admin/security?provider=auth-oidc`)
  await expect(page.getByText(/That sign-in belongs to someone else/)).toBeVisible()
  await expect(
    section(page, `Switch to ${label}`).getByRole("button", { name: "Switch", exact: true }),
  ).toBeDisabled()

  await atIssuer(people.owner)
  await page.getByRole("button", { name: `Sign in at ${label} as a test` }).click()
  await expect(page).toHaveURL(`${origin}/admin/security?provider=auth-oidc`)
  await expect(
    page.getByText("Signed in as you. The test counts for 15 more minutes."),
  ).toBeVisible()
  await expect(page.getByRole("table", { name: "Who would match" })).toBeVisible()
  await shoot(page, "switch-redirect-ready")

  await switchTo(page, origin, label)
  await page.getByRole("button", { name: "Sign in with Acme", exact: true }).click()
  await expect(page).toHaveURL(`${origin}/admin/security`)
  await expect(page.getByText(`${label} · In use`)).toBeVisible()
})
