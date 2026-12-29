import { expect, test } from "@playwright/test"
import { api, unique } from "./helpers.ts"

// Dialogs say what is wrong where it is, keep or ask about what was typed, and let Escape close
// only an open list inside them.

test("New task from My tasks: the project's error stands by the project and goes once one is chosen; the task is mine", async ({
  page,
}) => {
  const project = await api<{ id: string; name: string }>(page.request, "POST", "/api/projects", {
    name: unique("Dialog project"),
  })
  await page.goto("/my-tasks?new=task")
  const dialog = page.getByRole("dialog", { name: "New task" })
  const title = unique("Mine from My tasks")
  await dialog.getByLabel("Task title").fill(title)
  await dialog.getByRole("button", { name: "Create task" }).click()

  const projectError = dialog.getByText("Choose a project for the task.")
  await expect(projectError).toBeVisible()
  // Under the project, not under the title: the title is fine.
  await expect(dialog.getByLabel("Task title")).not.toHaveAttribute("aria-invalid", "true")
  const projectBox = dialog.getByRole("button", { name: /^Project/ })
  await expect(projectBox).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(page.getByRole("listbox")).toBeVisible()
  await page.getByRole("option", { name: project.name }).click()
  await expect(projectError).toHaveCount(0)
  // The person is who it is for, unless changed.
  await expect(dialog.getByText("Olivia Owner")).toBeVisible()

  await dialog.getByRole("button", { name: "Create task" }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByText(title, { exact: true }).first()).toBeVisible()
})

test("New role without a permission: the error is scrolled to and focused", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 600 })
  await page.goto("/admin/roles")
  await page.getByRole("button", { name: "New role" }).click()
  const dialog = page.getByRole("dialog", { name: "New role" })
  await dialog.getByLabel("Name", { exact: true }).fill(unique("Empty role"))
  await dialog.getByRole("button", { name: "Create role" }).click()
  const error = dialog.getByText("Choose at least one permission.")
  await expect(error).toBeInViewport()
  await expect(error).toBeFocused()
})

test("New channel: a name with accents is taken, and the trigger's tooltip leaves the dialog alone", async ({
  page,
}) => {
  await page.goto("/chat")
  const trigger = page.getByRole("button", { name: "New channel" })
  await trigger.hover()
  await expect(page.getByRole("tooltip", { name: "New channel" })).toBeVisible()
  await trigger.click()
  const dialog = page.getByRole("dialog", { name: "New channel" })
  await expect(dialog).toBeVisible()
  await expect(page.getByRole("tooltip")).toHaveCount(0)

  const suffix = Date.now().toString(36)
  await dialog.getByLabel("Name", { exact: true }).fill(`Coordenação São Paulo ${suffix}`)
  await expect(dialog.getByText(`coordenacao-sao-paulo-${suffix}`)).toBeVisible()
  await dialog.getByRole("button", { name: "Create channel" }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole("region", { name: /^Messages in / })).toContainText(
    `coordenacao-sao-paulo-${suffix}`,
  )
})

test("a refused name shows the server's own reason, not 'Something went wrong'", async ({
  page,
}) => {
  await page.goto("/chat")
  await page.getByRole("button", { name: "New channel" }).click()
  const dialog = page.getByRole("dialog", { name: "New channel" })
  const name = `taken-${Date.now().toString(36)}`
  await api(page.request, "POST", "/api/chat/channels", { name, kind: "public" })
  await dialog.getByLabel("Name", { exact: true }).fill(name)
  await dialog.getByRole("button", { name: "Create channel" }).click()
  await expect(dialog.getByRole("alert")).toBeVisible()
  await expect(dialog.getByRole("alert")).not.toHaveText("Something went wrong")
})

test("typed text in a dialog is asked about before Escape throws it away", async ({ page }) => {
  await page.goto("/admin/roles")
  await page.getByRole("button", { name: "New role" }).click()
  const dialog = page.getByRole("dialog", { name: "New role" })
  await dialog.getByLabel("Name", { exact: true }).fill("Half a role")

  // Escape with typed text asks; keeping on finds it as it was.
  await dialog.getByLabel("Name", { exact: true }).focus()
  await page.keyboard.press("Escape")
  const ask = page.getByRole("alertdialog", { name: "Discard what you typed?" })
  await expect(ask).toBeVisible()
  await ask.getByRole("button", { name: "Keep editing" }).click()
  await expect(dialog.getByLabel("Name", { exact: true })).toHaveValue("Half a role")
  await page.keyboard.press("Escape")
  await ask.getByRole("button", { name: "Discard" }).click()
  await expect(dialog).toBeHidden()
})

test("Escape in the new task dialog's select closes the list only; the draft stays", async ({
  page,
}) => {
  await page.goto("/my-tasks?new=task")
  const dialog = page.getByRole("dialog", { name: "New task" })
  await dialog.getByLabel("Task title").fill("Kept while choosing")
  await dialog.getByRole("button", { name: /^Priority/ }).focus()
  await page.keyboard.press("Enter")
  await expect(page.getByRole("listbox")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("listbox")).toHaveCount(0)
  await expect(dialog).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(dialog).toBeHidden()
  // Kept as a draft: opening again finds it.
  await page.getByRole("button", { name: "New task" }).first().click()
  await expect(dialog.getByLabel("Task title")).toHaveValue("Kept while choosing")
})
