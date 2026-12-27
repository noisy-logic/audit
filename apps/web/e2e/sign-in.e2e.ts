/**
 * Signing in through every kind of provider the server takes, each on a server of its own
 * (`support/auth-lab.ts`, started in a Bun process by this spec): the testkit's fake provider
 * (mail and password, second step, redirect, refusals, the provider down, recovery mode), and the
 * bundled components against real services: a company password service, an OpenID Connect
 * issuer and a Better Auth server. Every test starts signed out, in a browser of its own.
 */
import { type ChildProcess, spawn } from "node:child_process"
import { existsSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, type Page, test } from "@playwright/test"

interface People {
  readonly owner: string
  readonly member: string
  readonly twoStep: string
}

interface Lab {
  readonly control: string
  readonly password: string
  readonly totpSecret: string
  readonly fake: { origin: string; recovery: string; people: People; totp: string }
  readonly passwordService: { origin: string; people: People }
  readonly oidc: { origin: string; issuer: string; people: People }
  readonly better: { origin: string; their: string; people: People; totpSecret: string }
}

const INFO_FILE = join(tmpdir(), `audit-e2e-auth-lab-${process.pid}.json`)
let lab: Lab
let servers: ChildProcess | undefined

test.use({ storageState: { cookies: [], origins: [] } })
test.describe.configure({ mode: "serial" })

test.beforeAll(async () => {
  test.setTimeout(180_000)
  rmSync(INFO_FILE, { force: true })
  servers = spawn("bun", ["e2e/support/auth-lab.ts", INFO_FILE], {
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

const control = async (path: string, body?: unknown) => {
  const response = await fetch(`${lab.control}${path}`, {
    method: body === undefined ? "GET" : "POST",
    ...(body === undefined
      ? {}
      : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  })
  expect(response.ok).toBe(true)
  return response.status === 204 ? null : ((await response.json()) as Record<string, string>)
}

const totp = async (secret: string) =>
  (await control(`/totp?secret=${encodeURIComponent(secret)}`))?.code ?? ""

/** Fills the provider's mail-and-password form and sends it. */
const submitCredentials = async (page: Page, email: string, password: string) => {
  await page.getByLabel("Email", { exact: true }).fill(email)
  await page.getByLabel("Password", { exact: true }).fill(password)
  await page.getByRole("button", { name: "Sign in", exact: true }).click()
}

const signedIn = (page: Page, origin: string) =>
  expect(page).toHaveURL(`${origin}/projects`, { timeout: 15_000 })

const signOut = async (page: Page) => {
  await page.getByRole("button", { name: /^Account:/ }).click()
  await page.getByRole("menuitem", { name: "Sign out", exact: true }).click()
}

/** The fake provider's sign-in page: it signs `email` in and sends the browser back. */
const fakeSignsIn = async (page: Page, email: string) => {
  await page.route("https://idp.fake.example/**", async (route) => {
    const answer = await fetch(
      `${lab.control}/fake/authorize?${new URLSearchParams({ url: route.request().url(), email })}`,
    )
    const { location } = (await answer.json()) as { location: string }
    await route.fulfill({ status: 302, headers: { location } })
  })
}

test.describe("the fake provider", () => {
  test("mail and password sign in; a refusal keeps the address and starts again at the password", async ({
    page,
  }) => {
    const { origin, people } = lab.fake
    await page.goto(`${origin}/sign-in`)
    await submitCredentials(page, people.member, "not their password")
    await expect(page.getByRole("alert")).toHaveText(
      "Those details did not work. Check them and try again.",
    )
    await expect(page.getByLabel("Password", { exact: true })).toBeFocused()
    await expect(page.getByLabel("Email", { exact: true })).toHaveValue(people.member)
    await page.getByLabel("Password", { exact: true }).fill(lab.password)
    await page.getByRole("button", { name: "Sign in", exact: true }).click()
    await signedIn(page, origin)

    // Signing out leads back to the sign-in page: the fake has no page of its own for it.
    await signOut(page)
    await expect(page).toHaveURL(`${origin}/sign-in`)
    await expect(page.getByRole("heading", { name: "Sign in", exact: true })).toBeVisible()
  })

  test("the second step: focus on the code, a wrong one said there, back keeps the address", async ({
    page,
  }) => {
    const { origin, people, totp: code } = lab.fake
    await page.goto(`${origin}/sign-in`)
    await submitCredentials(page, people.twoStep, lab.password)
    await expect(page.getByRole("heading", { name: "Confirm it is you" })).toBeVisible()
    const field = page.getByLabel("Authentication code", { exact: true })
    await expect(field).toBeFocused()

    await field.fill("000000")
    await page.getByRole("button", { name: "Verify", exact: true }).click()
    await expect(page.getByText("That code did not work. Check it and try again.")).toBeVisible()
    await expect(field).toBeFocused()

    await page.getByRole("button", { name: "Back to sign in", exact: true }).click()
    await expect(page.getByLabel("Email", { exact: true })).toHaveValue(people.twoStep)
    await page.getByLabel("Password", { exact: true }).fill(lab.password)
    await page.getByRole("button", { name: "Sign in", exact: true }).click()
    await page.getByLabel("Authentication code", { exact: true }).fill(code)
    await page.getByRole("button", { name: "Verify", exact: true }).click()
    await signedIn(page, origin)
  })

  test("a redirect signs in at the provider and comes back", async ({ page }) => {
    const { origin, people } = lab.fake
    await fakeSignsIn(page, people.member)
    await page.goto(`${origin}/sign-in`)
    await page.getByRole("button", { name: "Fake", exact: true }).click()
    await signedIn(page, origin)
  })

  test("a redirect the provider refuses, and someone nobody here knows, are told apart", async ({
    page,
  }) => {
    const { origin, people } = lab.fake
    await control("/fake", { redirectError: "access_denied" })
    try {
      await fakeSignsIn(page, people.member)
      await page.goto(`${origin}/sign-in`)
      await page.getByRole("button", { name: "Fake", exact: true }).click()
      await expect(page).toHaveURL(/\/sign-in\?error=refused$/)
      await expect(page.getByRole("alert")).toHaveText(
        "The sign-in was not accepted. Try again, or use another account there.",
      )
    } finally {
      await control("/fake", { redirectError: null })
    }

    await page.unrouteAll()
    await fakeSignsIn(page, "stranger@example.test")
    await page.getByRole("button", { name: "Fake", exact: true }).click()
    await expect(page).toHaveURL(/\/sign-in\?error=needs_admin$/)
    await expect(page.getByRole("alert")).toContainText("is not linked to anyone in this workspace")
  })

  test("the provider down: unavailable, never a wrong password; trying again once it is back", async ({
    page,
  }) => {
    const { origin, people } = lab.fake
    await page.goto(`${origin}/sign-in`)
    await control("/fake", { down: true })
    try {
      await submitCredentials(page, people.member, lab.password)
      await expect(page.getByRole("heading", { name: "Sign-in is unavailable" })).toBeVisible()
      await expect(page.getByRole("heading", { name: "Sign-in is unavailable" })).toBeFocused()
    } finally {
      await control("/fake", { down: false })
    }
    await page.getByRole("button", { name: "Try again", exact: true }).click()
    await submitCredentials(page, people.member, lab.password)
    await signedIn(page, origin)
  })

  test("recovery mode, and a recovery link that no longer works", async ({ page }) => {
    await page.goto(`${lab.fake.recovery}/sign-in`)
    await expect(
      page.getByRole("heading", { name: "The server is in recovery mode" }),
    ).toBeVisible()
    await expect(page.getByText("audit auth recover")).toBeVisible()
    await expect(page.getByLabel("Email", { exact: true })).toHaveCount(0)

    await page.goto(`${lab.fake.recovery}/api/auth/recover/not-a-real-link`)
    await page.getByRole("button", { name: "Continue" }).click()
    await expect(page).toHaveURL(/\/sign-in\?error=recovery$/)
    await expect(page.getByText("The server is in recovery mode")).toBeVisible()

    // Out of recovery mode, the link's answer is said over the usual ways in.
    await page.goto(`${lab.fake.origin}/sign-in?error=recovery`)
    await expect(page.getByRole("alert")).toHaveText(
      "That recovery link has expired or was used already. Run audit auth recover on the server for a new one.",
    )
    await expect(page.getByLabel("Email", { exact: true })).toBeVisible()
  })
})

test.describe("a company password service", () => {
  test("its own reset page, and its second step", async ({ page }) => {
    const { origin, people } = lab.passwordService
    await page.goto(`${origin}/sign-in`)
    await expect(
      page.getByRole("link", { name: "Forgot your password?", exact: true }),
    ).toHaveAttribute("href", "https://accounts.example.test/reset")
    await submitCredentials(page, people.twoStep, lab.password)
    const field = page.getByLabel("Authentication code", { exact: true })
    await expect(field).toBeFocused()
    await field.fill(await totp(lab.totpSecret))
    await page.getByRole("button", { name: "Verify", exact: true }).click()
    await signedIn(page, origin)
  })

  test("the service down says sign-in is unavailable", async ({ page }) => {
    const { origin, people } = lab.passwordService
    await page.goto(`${origin}/sign-in`)
    await control("/password", { mode: "down" })
    try {
      await submitCredentials(page, people.member, lab.password)
      await expect(page.getByRole("heading", { name: "Sign-in is unavailable" })).toBeVisible()
    } finally {
      await control("/password", { mode: "normal" })
    }
  })
})

test.describe("OpenID Connect", () => {
  test("signs in at the issuer, and signing out ends the session there too", async ({ page }) => {
    const { origin, people, issuer } = lab.oidc
    await control("/oidc/sign-in", { email: people.member })
    await page.goto(`${origin}/sign-in`)
    await page.getByRole("button", { name: "Sign in with Acme", exact: true }).click()
    await signedIn(page, origin)

    await signOut(page)
    await expect(page).toHaveURL(new RegExp(`^${issuer}/logout\\?`))
    const back = new URL(page.url()).searchParams.get("post_logout_redirect_uri")
    expect(back).toBe(`${origin}/sign-in`)
    await expect(page.getByText("Signed out at Acme")).toBeVisible()
  })
})

test.describe("Better Auth", () => {
  test("their own session: continue as that person, or say it is someone else", async ({
    page,
    context,
  }) => {
    const { origin, people } = lab.better
    const session = await control("/better/session", { email: people.member })
    await context.addCookies([
      {
        name: "better-auth.session_token",
        value: session?.value ?? "",
        domain: "127.0.0.1",
        path: "/",
      },
    ])
    await page.goto(`${origin}/sign-in`)
    await expect(
      page.getByRole("link", { name: "Forgot your password?", exact: true }),
    ).toHaveAttribute("href", "https://acme.example.test/forgot-password")
    const theirs = page.getByRole("button", {
      name: "Continue with your Acme session",
      exact: true,
    })
    await theirs.click()
    await expect(page).toHaveURL(/\/sign-in\?continue=1$/)
    const asking = page.getByRole("heading", { name: `Continue as ${people.member}?` })
    await expect(asking).toBeVisible()

    // Saying no leads to the other ways in, focus at their top.
    await page.getByRole("button", { name: "Not you? Use another account", exact: true }).click()
    await expect(page.getByRole("heading", { name: "Sign in", exact: true })).toBeFocused()
    await expect(page.getByLabel("Email", { exact: true })).toBeVisible()

    await theirs.click()
    await page.getByRole("button", { name: `Continue as ${people.member}`, exact: true }).click()
    await signedIn(page, origin)
  })

  test("mail and password with their two-factor step", async ({ page }) => {
    const { origin, people, totpSecret } = lab.better
    await page.goto(`${origin}/sign-in`)
    await submitCredentials(page, people.twoStep, lab.password)
    const field = page.getByLabel("Authentication code", { exact: true })
    await expect(field).toBeFocused()
    await field.fill(await totp(totpSecret))
    await page.getByRole("button", { name: "Verify", exact: true }).click()
    await signedIn(page, origin)
  })
})
