/**
 * Places of installed components on screens still being rebuilt: the probe's group on the search
 * page and its hit in the palette, its notification in the inbox, and its slash command and doc
 * block in a doc. Turned off, its block shows its source and the doc keeps its fence. The probe is
 * installed through the API (`components-shared.ts`).
 */
import { expect, test, type Page } from "@playwright/test"
import { sidebarEntry, turnOff, turnOnBundled } from "./components-shared.ts"
import { api, unique } from "./helpers.ts"

test.describe.configure({ mode: "serial" })

test.beforeEach(async ({ page }) => {
  await turnOnBundled(page.request, "probe")
})

const addNote = async (page: Page) => {
  const text = unique("probe note")
  await api(page.request, "POST", "/api/components/probe/notes", { text })
  return text
}

test("its notes are a group of the search page and hits of the palette", async ({ page }) => {
  const text = await addNote(page)
  await page.goto(`/search?q=${encodeURIComponent(text)}`)
  const group = page.getByRole("region", { name: "Probe notes" })
  await expect(group.getByRole("link", { name: text })).toBeVisible()

  await page.keyboard.press("Control+k")
  const palette = page.getByRole("dialog", { name: "Search or run a command" })
  await palette.getByRole("combobox").fill(text)
  await expect(palette.getByRole("option", { name: text })).toHaveAttribute("aria-selected", "true")
  await palette.getByRole("combobox").press("Enter")
  await expect(page).toHaveURL(/\/x\/probe\/notes\/\d+$/)
})

test("its notification opens its page", async ({ page }) => {
  await page.goto("/x/probe")
  await page.getByRole("button", { name: "Notify me" }).click()
  await page.goto("/inbox")
  await page.getByRole("link", { name: "Probe · Probe says hello" }).first().click()
  await expect(page).toHaveURL(/\/x\/probe\/notes\/1$/)
})

test("its slash command inserts its block; turned off, everything is gone and the doc intact", async ({
  page,
}) => {
  const project = await api<{ id: string; slug: string }>(page.request, "POST", "/api/projects", {
    name: unique("Components project"),
  })
  const doc = await api<{ id: string }>(page.request, "POST", "/api/docs", {
    parentId: project.id,
    title: unique("Probe blocks"),
  })
  await page.goto(`/p/${project.slug}/docs/${doc.id}`)
  const editor = page.locator(".ProseMirror.rich-text").first()
  await expect(editor).toHaveAttribute("contenteditable", "true")
  await editor.click()
  await page.keyboard.type("/probe", { delay: 20 })
  await page.getByRole("option", { name: "Probe note", exact: true }).click()
  const block = page.getByTestId("probe-block")
  await expect(block).toContainText("Probe block: hello from the probe")
  await block.getByRole("button", { name: "Shout" }).click()
  await expect(editor.locator("pre").first()).toContainText("hello from the probe!")
  await expect(block).toContainText("hello from the probe!")
  await expect
    .poll(async () => (await page.request.get(`/api/docs/${doc.id}/export/md`)).text(), {
      timeout: 15_000,
    })
    .toContain("```probe.note\nhello from the probe!\n```")

  // Turned off while the doc is open: the block shows its source; nothing else changes.
  await turnOff(page.request, "probe")
  await expect(block).toBeHidden()
  await expect(editor.locator("pre")).toContainText("hello from the probe!")
  await expect(sidebarEntry(page)).toBeHidden()
  expect(await (await page.request.get(`/api/docs/${doc.id}/export/md`)).text()).toContain(
    "```probe.note\nhello from the probe!\n```",
  )
  await page.goto("/search?q=probe")
  await expect(page.getByRole("region", { name: "Probe notes" })).toBeHidden()
})
