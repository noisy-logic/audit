/**
 * The inbox: notifications arrive live, a task opens beside the list on a wide screen, views
 * narrow the list, the keys read, archive and bring back, an item of a project closed to the
 * person is gone with its title, and an installed component's notification opens its page.
 */
import { expect, test, type Page } from "@playwright/test"
import { turnOnBundled } from "./components-shared.ts"
import { anotherMember, unique } from "./helpers.ts"
import { createProject, createTask, expectAccessible, send, userIdOf } from "./home-shared.ts"

const list = (page: Page) => page.getByRole("list", { name: "Notifications", exact: true })
/** A row by what it is about, which its name starts with, then its kind (`subject, kind`). */
const row = (page: Page, subject: string, kind = "Task assigned") =>
  list(page).getByRole("link", {
    name: new RegExp(`^${subject.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*, ${kind}`),
  })

test("a notification arrives live, opens beside the list, and is read", async ({
  page,
  browser,
}) => {
  const project = await createProject(page.request, "Inbox project")
  const someone = await anotherMember(page, browser)
  try {
    const inbox = someone.page
    await inbox.setViewportSize({ width: 1440, height: 900 })
    await inbox.goto("/inbox")
    await expect(inbox.getByRole("heading", { name: "Inbox", level: 1 })).toBeVisible()

    // Assigned while the inbox is open: the row comes without a reload, unread.
    const title = unique("Live task")
    const task = await createTask(page.request, project, title, {
      assignees: [await userIdOf(someone.context.request)],
    })
    // The row says what it is about first, then the kind.
    const name = `${project.slug}#${task.number} ${title}`
    await expect(row(inbox, name)).toBeVisible({ timeout: 15_000 })
    await expect(row(inbox, name)).toContainText("unread")
    // The title is shown first; the project and the number are in the quiet line under it.
    const item = row(inbox, name).locator("xpath=ancestor::li[1]")
    await expect(item).toContainText(`${project.name} #${task.number}`)
    // A real link: Ctrl+click opens it in a tab of its own and leaves the row unread.
    await expect(row(inbox, name)).toHaveAttribute(
      "href",
      new RegExp(`^/p/${project.slug}/t/${task.number}`),
    )
    const [tab] = await Promise.all([
      someone.context.waitForEvent("page"),
      row(inbox, name).click({ modifiers: ["ControlOrMeta"] }),
    ])
    await tab.close()
    await expect(row(inbox, name)).toContainText("unread")

    // Opened, it shows beside the list and is read.
    await row(inbox, name).click()
    const opened = inbox.getByRole("region", { name: "Opened item" })
    await expect(opened.getByRole("textbox", { name: "Title", exact: true })).toHaveValue(title)
    await expect(inbox).toHaveURL(/\/inbox\?item=/)
    await expect(row(inbox, name)).not.toContainText("unread")
    await opened.getByRole("button", { name: "Close" }).click()
    await expect(opened).toBeHidden()
    await expect(row(inbox, name)).toBeFocused()
  } finally {
    await someone.context.close()
  }
})

test("keys move, read and archive; views narrow; the archive brings an item back", async ({
  page,
  browser,
}) => {
  const project = await createProject(page.request, "Inbox keys")
  const someone = await anotherMember(page, browser)
  try {
    const member = await userIdOf(someone.context.request)
    const first = unique("First keyed")
    const second = unique("Second keyed")
    const a = await createTask(page.request, project, first, { assignees: [member] })
    const b = await createTask(page.request, project, second, { assignees: [member] })
    const nameA = `${project.slug}#${a.number} ${first}`
    const nameB = `${project.slug}#${b.number} ${second}`

    const inbox = someone.page
    await inbox.goto("/inbox")
    await expect(row(inbox, nameB)).toBeVisible({ timeout: 15_000 })
    // The newest first; j moves down to the older one.
    await row(inbox, nameB).focus()
    await inbox.keyboard.press("j")
    await expect(row(inbox, nameA)).toBeFocused()
    await inbox.keyboard.press("k")
    await expect(row(inbox, nameB)).toBeFocused()

    // r reads it, and r again makes it unread.
    await inbox.keyboard.press("r")
    await expect(row(inbox, nameB)).not.toContainText("unread")
    await inbox
      .getByRole("radiogroup", { name: "Show" })
      .locator("label", { hasText: /^Unread$/ })
      .click()
    await expect(row(inbox, nameB)).toBeHidden()
    await expect(row(inbox, nameA)).toBeVisible()
    await inbox
      .getByRole("radiogroup", { name: "Show" })
      .locator("label", { hasText: /^Assigned$/ })
      .click()
    await expect(row(inbox, nameB)).toBeVisible()
    await row(inbox, nameB).focus()
    await inbox.keyboard.press("r")
    await expect(row(inbox, nameB)).toContainText("unread")

    // e archives: gone from the inbox, in the archive, and e there brings it back.
    await inbox.keyboard.press("e")
    await expect(row(inbox, nameB)).toBeHidden()
    await inbox
      .getByRole("radiogroup", { name: "Show" })
      .locator("label", { hasText: /^Archived$/ })
      .click()
    await expect(row(inbox, nameB)).toBeVisible()
    await row(inbox, nameB).focus()
    await inbox.keyboard.press("e")
    await expect(row(inbox, nameB)).toBeHidden()
    await inbox
      .getByRole("radiogroup", { name: "Show" })
      .locator("label", { hasText: /^All$/ })
      .click()
    await expect(row(inbox, nameB)).toBeVisible()

    // Mark all read leaves nothing unread.
    await inbox.getByRole("button", { name: "Mark all read" }).click()
    await expect(list(inbox).getByText("unread")).toHaveCount(0)
    await inbox.reload()
    await expect(row(inbox, nameA)).not.toContainText("unread")
  } finally {
    await someone.context.close()
  }
})

test("an item of a project closed to the person goes, title and all", async ({ page, browser }) => {
  const project = await createProject(page.request, "Closed later", { visibility: "restricted" })
  const someone = await anotherMember(page, browser)
  try {
    const member = await userIdOf(someone.context.request)
    await send(page.request, `/api/projects/${project.id}/access`, {
      principalType: "user",
      principalId: member,
      role: "editor",
    })
    const title = unique("Confidential task")
    await createTask(page.request, project, title, { assignees: [member] })
    const inbox = someone.page
    await inbox.goto("/inbox")
    await expect(list(inbox).getByText(title)).toBeVisible({ timeout: 15_000 })

    await send(page.request, `/api/projects/${project.id}/access/revoke`, {
      principalType: "user",
      principalId: member,
    })
    await inbox.reload()
    await expect(inbox.getByRole("heading", { name: "Inbox", level: 1 })).toBeVisible()
    await expect(inbox.locator("body")).not.toContainText(title)
    await expect(inbox.locator("body")).not.toContainText(project.name)
  } finally {
    await someone.context.close()
  }
})

test("an installed component's notification opens its page", async ({ page }) => {
  await turnOnBundled(page.request, "probe")
  await page.goto("/x/probe")
  await page.getByRole("button", { name: "Notify me" }).click()
  await page.goto("/inbox")
  await row(page, "Probe says hello", "Probe").first().click()
  await expect(page).toHaveURL(/\/x\/probe\/notes\/1$/)
})

test("on a phone the quiet line of a row keeps its time whole", async ({ page, browser }) => {
  const project = await createProject(page.request, "A project with a rather long name")
  const someone = await anotherMember(page, browser)
  try {
    const inbox = someone.page
    await inbox.setViewportSize({ width: 375, height: 812 })
    const title = unique("Phone task")
    const task = await createTask(page.request, project, title, {
      assignees: [await userIdOf(someone.context.request)],
    })
    await inbox.goto("/inbox")
    const name = `${project.slug}#${task.number} ${title}`
    const item = row(inbox, name).locator("xpath=ancestor::li[1]")
    const time = item.locator("time")
    await expect(time).toBeVisible({ timeout: 15_000 })
    const line = await time.locator("..").boundingBox()
    const box = await time.boundingBox()
    if (line === null || box === null) throw new Error("the row is not laid out")
    expect(box.x + box.width).toBeLessThanOrEqual(line.x + line.width + 0.5)
    expect(await time.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  } finally {
    await someone.context.close()
  }
})

test("the inbox has no serious accessibility violation, light, dark and on a phone", async ({
  page,
}) => {
  await expectAccessible(page, "/inbox")
  await page.evaluate(() => localStorage.setItem("audit.theme", "dark"))
  await expectAccessible(page, "/inbox")
  await page.setViewportSize({ width: 375, height: 812 })
  await expectAccessible(page, "/inbox")
})
