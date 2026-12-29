import { expect, test, type APIRequestContext, type Page } from "@playwright/test"
import { BASE_URL, api, unique } from "./helpers.ts"

// Self sign-up asks for a name (optional) and an email only. The applicant then reaches the invite
// link (mailed, or copied by an administrator after approval) and chooses a password on the join page.
// The default e2e server has no SMTP, so requests wait for approval. The owner session comes from the
// project's storageState; visitors start with an empty one. The administrator's side (policy,
// approvals) goes through the API until the admin console is rebuilt.

const PASSWORD = "a fresh password 123"
const ALLOWED_DOMAIN = "signup.e2e.test"

const visitorEmail = (label: string) =>
  `${unique(label).replaceAll(" ", ".").toLowerCase()}@${ALLOWED_DOMAIN}`

const requestSignup = async (page: Page, email: string) => {
  await page.goto("/signup")
  await page.getByLabel("Email", { exact: true }).fill(email)
  await page.getByRole("button", { name: "Create account", exact: true }).click()
}

const joinWith = async (page: Page, link: string) => {
  await page.goto(link)
  await expect(page.getByLabel("Email", { exact: true })).toHaveValue(/@/)
  await page.getByLabel("Your name", { exact: true }).fill("Visitor Applicant")
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD)
  await page.getByRole("button", { name: "Create account and join", exact: true }).click()
}

const trySignIn = async (page: Page, email: string) => {
  await page.goto("/sign-in")
  await page.getByLabel("Email", { exact: true }).fill(email)
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD)
  await page.getByRole("button", { name: "Sign in", exact: true }).click()
}

/** Sets the workspace sign-up policy as the owner; `origin` is the server `request` talks to. */
const signupPolicy = async (
  request: APIRequestContext,
  mode: "closed" | "domains",
  origin = BASE_URL,
) => {
  const response = await request.fetch("/api/workspace", {
    method: "PATCH",
    data: { signupPolicy: { mode, domains: mode === "closed" ? [] : [ALLOWED_DOMAIN] } },
    headers: { origin },
  })
  expect(response.ok(), await response.text()).toBe(true)
}

interface PendingSignup {
  readonly id: string
  readonly email: string
}

test("sign-up by approval: request, reject, approve, copy link, join and sign in", async ({
  page,
  browser,
}) => {
  const applicant = visitorEmail("applicant")
  const rejected = visitorEmail("rejected")
  const outsider = `${unique("outsider").replaceAll(" ", ".").toLowerCase()}@elsewhere.e2e.test`

  // The owner allows one domain. The policy is restored to closed at the end.
  await signupPolicy(page.request, "domains")

  const visitor = await browser.newContext({
    baseURL: BASE_URL,
    storageState: { cookies: [], origins: [] },
  })
  try {
    const guest = await visitor.newPage()

    await requestSignup(guest, applicant)
    await expect(guest.getByText("Request received", { exact: true })).toBeVisible()

    await requestSignup(guest, outsider)
    await expect(guest.getByText("Sign-up is closed", { exact: true })).toBeVisible()

    // Asking again with the same address gets the same answer; the newer request replaces the older.
    await requestSignup(guest, applicant)
    await expect(guest.getByText("Request received", { exact: true })).toBeVisible()

    await requestSignup(guest, rejected)
    await expect(guest.getByText("Request received", { exact: true })).toBeVisible()

    // Nothing is signed in before approval.
    await trySignIn(guest, applicant)
    await expect(guest.getByRole("alert")).toBeVisible()
    await expect(guest).toHaveURL(/\/sign-in$/)

    const pending = await api<ReadonlyArray<PendingSignup>>(
      page.request,
      "GET",
      "/api/admin/signups",
    )
    const find = (email: string) => pending.filter((signup) => signup.email === email)
    expect(find(applicant)).toHaveLength(1)
    expect(find(rejected)).toHaveLength(1)
    expect(find(outsider)).toHaveLength(0)

    const rejecting = await page.request.post(
      `/api/admin/signups/${find(rejected)[0]!.id}/reject`,
      { headers: { origin: BASE_URL } },
    )
    expect(rejecting.ok()).toBe(true)
    const approved = await api<{ url: string }>(
      page.request,
      "POST",
      `/api/admin/signups/${find(applicant)[0]!.id}/approve`,
    )
    const link = approved.url
    expect(link).toMatch(/\/join\/\S+/)

    await joinWith(guest, link)
    await expect(guest).toHaveURL(/^https?:\/\/[^/]+\/$/)
    await expect(guest.locator("main").first()).toBeVisible()

    // The invite is single use: the same link no longer works.
    await guest.goto(link)
    await expect(guest.getByText("Invite unavailable", { exact: true })).toBeVisible()

    // The new password signs in on its own.
    await guest.context().clearCookies()
    await trySignIn(guest, applicant)
    await expect(guest).toHaveURL(/^https?:\/\/[^/]+\/$/)

    // A rejected request never opens an account.
    const stranger = await browser.newContext({
      baseURL: BASE_URL,
      storageState: { cookies: [], origins: [] },
    })
    try {
      const rejectedGuest = await stranger.newPage()
      await trySignIn(rejectedGuest, rejected)
      await expect(rejectedGuest.getByRole("alert")).toBeVisible()
      await expect(rejectedGuest).toHaveURL(/\/sign-in$/)
    } finally {
      await stranger.close()
    }
  } finally {
    await visitor.close()
    await signupPolicy(page.request, "closed")
  }
})

type CapturedMail = { readonly to: string; readonly subject: string; readonly text: string }

// The mail server (`bun run e2e`, source runs) sends through the SMTP capture; the spec reads it.
const mailbox = async (to: string): Promise<CapturedMail[]> => {
  const response = await fetch(process.env.E2E_MAIL_CAPTURE_URL ?? "")
  const all = (await response.json()) as CapturedMail[]
  return all.filter((message) => message.to === to)
}

test("sign-up by email: mailed invite joins the workspace; a newer request replaces the older link", async ({
  browser,
}) => {
  test.skip(
    process.env.E2E_MAIL_BASE_URL === undefined,
    "needs the mail server that `bun run e2e` starts",
  )
  const mailUrl = process.env.E2E_MAIL_BASE_URL ?? ""
  const applicant = visitorEmail("mail applicant")

  // The owner of the mail server sets the password from the one-time link and allows the domain.
  const ownerContext = await browser.newContext({
    baseURL: mailUrl,
    storageState: { cookies: [], origins: [] },
  })
  try {
    const owner = await ownerContext.newPage()
    await owner.goto(process.env.E2E_MAIL_OWNER_RESET_URL ?? "")
    await owner.getByLabel("New password", { exact: true }).fill("correct horse battery staple")
    await owner.getByRole("button", { name: "Change password", exact: true }).click()
    await expect(owner.getByText("Password changed", { exact: true })).toBeVisible()
    await owner.goto("/sign-in")
    await owner.getByLabel("Email", { exact: true }).fill("owner@e2e.test")
    await owner.getByLabel("Password", { exact: true }).fill("correct horse battery staple")
    await owner.getByRole("button", { name: "Sign in", exact: true }).click()
    await expect(owner).toHaveURL(/^https?:\/\/[^/]+\/$/)
    await signupPolicy(owner.request, "domains", mailUrl)
  } finally {
    await ownerContext.close()
  }

  const visitor = await browser.newContext({
    baseURL: mailUrl,
    storageState: { cookies: [], origins: [] },
  })
  try {
    const guest = await visitor.newPage()
    await requestSignup(guest, applicant)
    await expect(guest.getByText("Check your email", { exact: true })).toBeVisible()

    // The mail carries the invite link bound to the requested address.
    await expect.poll(async () => (await mailbox(applicant)).length).toBe(1)
    const [first] = await mailbox(applicant)
    // Mail bodies are quoted-printable: a soft break is "=" at line end and must not join the token.
    const firstLink = first?.text.replace(/=\r?\n/g, "").match(/https?:\/\/\S+\/join\/[\w-]+/)?.[0]
    expect(firstLink).toBeDefined()

    // Asking again replaces the unused invite: the first link stops working.
    await requestSignup(guest, applicant)
    await expect(guest.getByText("Check your email", { exact: true })).toBeVisible()
    await expect.poll(async () => (await mailbox(applicant)).length).toBe(2)
    const [, second] = await mailbox(applicant)
    const secondLink = second?.text
      .replace(/=\r?\n/g, "")
      .match(/https?:\/\/\S+\/join\/[\w-]+/)?.[0]
    expect(secondLink).toBeDefined()

    await guest.goto(firstLink ?? "")
    await expect(guest.getByText("Invite unavailable", { exact: true })).toBeVisible()

    await joinWith(guest, secondLink ?? "")
    await expect(guest).toHaveURL(/^https?:\/\/[^/]+\/$/)
    await expect(guest.locator("main").first()).toBeVisible()

    await guest.context().clearCookies()
    await trySignIn(guest, applicant)
    await expect(guest).toHaveURL(/^https?:\/\/[^/]+\/$/)
  } finally {
    await visitor.close()
  }
})

test("signed out, the pages carry the workspace's name and accent, and say what is off up front", async ({
  browser,
}) => {
  const visitor = await browser.newContext({
    baseURL: BASE_URL,
    storageState: { cookies: [], origins: [] },
  })
  try {
    const guest = await visitor.newPage()
    await guest.goto("/sign-in")
    await expect(guest.getByText("E2E Workspace", { exact: true })).toBeVisible()
    // The workspace's accent (#4f46e5), not the stock one.
    await expect
      .poll(() =>
        guest.evaluate(() =>
          document.documentElement.style.getPropertyValue("--workspace-accent").trim(),
        ),
      )
      .not.toBe("")

    // Sign-up is closed by default: no form to fill in first.
    await guest.goto("/signup")
    await expect(guest.getByRole("heading", { name: "Sign-up is closed" })).toBeVisible()
    await expect(guest.getByLabel("Email", { exact: true })).toHaveCount(0)

    // The default e2e server sends no email: no promise of a reset link.
    await guest.goto("/forgot-password")
    await expect(
      guest.getByRole("heading", { name: "Password reset by email is off" }),
    ).toBeVisible()
    await expect(guest.getByLabel("Email", { exact: true })).toHaveCount(0)
  } finally {
    await visitor.close()
  }
})
