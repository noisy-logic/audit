/**
 * Who sees what in the settings and the admin console: a member and a guest change only their own
 * settings, an admin manages people but not components or the sign-in provider, and the owner has
 * all of it.
 */
import { expect, test, type Page } from "@playwright/test"
import { api, BASE_URL, newMember, OWNER, unique } from "./helpers.ts"

const noAccess = (page: Page) => page.getByText("You cannot change this", { exact: true })

/** Gives `member` a workspace role as the owner, with the proof the change needs. */
const setRole = async (owner: Page, member: Page, role: "admin" | "guest") => {
  const me = await api<{ userId: string }>(member.request, "GET", "/api/me")
  const { proof } = await api<{ proof: string }>(
    owner.request,
    "POST",
    "/api/auth/reauthenticate",
    {
      action: "roles.manage",
      password: OWNER.password,
    },
  )
  // The change answers no body, so it is sent as is.
  const changed = await owner.request.fetch("/api/members/role", {
    method: "POST",
    data: { userId: me.userId, role },
    headers: { origin: BASE_URL, "reauth-proof": proof },
  })
  expect(changed.ok()).toBe(true)
}

test("a member changes only their own settings", async ({ page, browser }) => {
  const member = await newMember(page, browser, "Plain member")
  try {
    const project = await api<{ slug: string }>(page.request, "POST", "/api/projects", {
      name: unique("Shared project"),
    })
    await member.page.goto("/settings/profile")
    await expect(member.page.getByRole("heading", { name: "Profile", level: 1 })).toBeVisible()
    await expect(member.page.getByRole("link", { name: "Admin", exact: true })).toHaveCount(0)
    for (const path of [
      "/admin",
      "/admin/members",
      "/admin/components",
      `/p/${project.slug}/settings`,
    ]) {
      await member.page.goto(path)
      await expect(noAccess(member.page)).toBeVisible()
    }
  } finally {
    await member.context.close()
  }
})

test("a guest changes only their own settings", async ({ page, browser }) => {
  const guest = await newMember(page, browser, "Guest")
  try {
    await setRole(page, guest.page, "guest")
    await guest.page.goto("/settings/notifications")
    await expect(guest.page.getByRole("heading", { name: "Notifications", level: 1 })).toBeVisible()
    for (const path of ["/admin/invites", "/admin/roles", "/admin/audit"]) {
      await guest.page.goto(path)
      await expect(noAccess(guest.page)).toBeVisible()
    }
  } finally {
    await guest.context.close()
  }
})

test("an admin manages people, not components or the sign-in provider", async ({
  page,
  browser,
}) => {
  const admin = await newMember(page, browser, "Second admin")
  try {
    await setRole(page, admin.page, "admin")
    await admin.page.goto("/admin/members")
    await expect(admin.page.getByRole("table", { name: "Members" })).toBeVisible()
    await admin.page.goto("/admin/security")
    await expect(admin.page.getByRole("heading", { name: "Sign-up" })).toBeVisible()
    await expect(admin.page.getByRole("heading", { name: "Sign-in provider" })).toHaveCount(0)
    await admin.page.goto("/admin/components")
    await expect(noAccess(admin.page)).toBeVisible()
  } finally {
    await admin.context.close()
  }
})

test("the owner reaches components and the sign-in provider", async ({ page }) => {
  await page.goto("/admin/components")
  await expect(page.getByRole("heading", { name: "Components", level: 1 })).toBeVisible()
  await page.goto("/admin/security")
  await expect(page.getByRole("heading", { name: "Sign-in provider" })).toBeVisible()
  await expect(page.getByText(/recovery works only from the server/)).toBeVisible()
})

test("the sidebar lists the pages of the settings and the admin console, and leads back", async ({
  page,
}) => {
  await page.goto("/projects")
  await page.getByRole("button", { name: /^Account: / }).click()
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click()
  const settings = page.getByRole("navigation", { name: "Settings", exact: true })
  await expect(settings.getByRole("link", { name: "Profile", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  )
  await settings.getByRole("link", { name: "Notifications", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Notifications", level: 1 })).toBeVisible()
  // The settings' way back is their parent, Home, wherever they were opened from.
  await settings.getByRole("link", { name: "Back to Home" }).click()
  await expect(page).toHaveURL(/\/$/)

  await page.getByRole("link", { name: "Admin", exact: true }).click()
  const admin = page.getByRole("navigation", { name: "Admin", exact: true })
  for (const name of ["Members", "Roles", "Security", "Audit log", "Components"]) {
    await admin.getByRole("link", { name, exact: true }).click()
    await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible()
    await expect(admin.getByRole("link", { name, exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    )
  }
})

test("branding's accent and default theme apply at once, without a Save or a reload", async ({
  page,
}) => {
  const before = await api<{ workspace: { accentColor: string; defaultTheme: string } }>(
    page.request,
    "GET",
    "/api/me",
  )
  const accent = () =>
    page.evaluate(() =>
      document.documentElement.style.getPropertyValue("--workspace-accent").trim(),
    )
  await page.goto("/admin/branding")
  await expect(page.getByRole("heading", { name: "Branding", level: 1 })).toBeVisible()
  const colour = page.getByLabel("Accent colour", { exact: true })
  const themes = page.getByRole("radiogroup", { name: "Default theme" })
  try {
    await colour.fill("#0f766e")
    await expect(page.getByText("Accent colour saved", { exact: true })).toBeVisible()
    await expect.poll(accent).toBe("#0f766e")
    const other = before.workspace.defaultTheme === "dark" ? "Light" : "Dark"
    await themes.getByText(other, { exact: true }).click()
    await expect(page.getByText("Default theme saved", { exact: true })).toBeVisible()
    await expect(page.locator("html")).toHaveClass(
      other === "Dark" ? /\bdark\b/ : /^(?!.*\bdark\b)/,
    )
    const after = await api<{ workspace: { accentColor: string; defaultTheme: string } }>(
      page.request,
      "GET",
      "/api/me",
    )
    expect(after.workspace).toMatchObject({
      accentColor: "#0f766e",
      defaultTheme: other.toLowerCase(),
    })
  } finally {
    // Back as it was: other tests share the workspace.
    const label = { light: "Light", dark: "Dark", system: "System" }[
      before.workspace.defaultTheme as "light" | "dark" | "system"
    ]
    await themes.getByText(label, { exact: true }).click()
    await expect(themes.getByRole("radio", { name: label, exact: true })).toBeChecked()
    await expect
      .poll(
        async () =>
          (await api<{ workspace: { defaultTheme: string } }>(page.request, "GET", "/api/me"))
            .workspace.defaultTheme,
      )
      .toBe(before.workspace.defaultTheme)
    await colour.fill(before.workspace.accentColor)
    await expect.poll(accent).toBe(before.workspace.accentColor)
  }
})
