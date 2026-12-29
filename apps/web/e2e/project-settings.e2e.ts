/**
 * A project's settings: renaming shows the new address and says the old one keeps working, which
 * it does; a label is added; deleting asks for the project's name.
 */
import { expect, test } from "@playwright/test"
import { anotherMember, api, unique } from "./helpers.ts"

test("renaming shows the new address and the old one still leads to the project", async ({
  page,
}) => {
  const project = await api<{ id: string; slug: string }>(page.request, "POST", "/api/projects", {
    name: unique("Settings project"),
  })
  const newName = unique("Renamed project")
  const newSlug = newName.toLowerCase().replaceAll(" ", "-")

  await page.goto(`/p/${project.slug}/settings`)
  await expect(page.getByRole("heading", { name: "Project settings", level: 1 })).toBeVisible()
  const name = page.getByLabel("Project name", { exact: true })
  await name.fill(newName)
  await expect(
    page.getByText(
      `New address: /p/${newSlug}. The old address /p/${project.slug} keeps working and leads here.`,
    ),
  ).toBeVisible()
  await page.getByRole("button", { name: "Rename", exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/p/${newSlug}/settings$`))

  await page.goto(`/p/${project.slug}/board`)
  await expect(page).toHaveURL(new RegExp(`/p/${newSlug}/board$`))
})

test("a label is added, and deleting asks for the project's name", async ({ page }) => {
  const projectName = unique("Doomed project")
  const project = await api<{ id: string; slug: string }>(page.request, "POST", "/api/projects", {
    name: projectName,
  })
  await page.goto(`/p/${project.slug}/settings`)
  await page.getByRole("button", { name: "Add label" }).click()
  await expect(page.getByLabel("Name of the label New label")).toHaveValue("New label")

  await page.getByRole("button", { name: "Delete", exact: true }).click()
  const dialog = page.getByRole("alertdialog", { name: `Delete ${projectName}?` })
  const confirm = dialog.getByRole("button", { name: "Delete project" })
  await expect(confirm).toBeDisabled()
  await dialog.getByRole("textbox").fill(projectName)
  await confirm.click()
  await expect(page).toHaveURL(/\/projects$/)
  await expect(page.getByRole("link", { name: projectName })).toHaveCount(0)
})

test("the lead and the role of everyone else apply at once", async ({ page }) => {
  const project = await api<{ id: string; slug: string }>(page.request, "POST", "/api/projects", {
    name: unique("Led project"),
  })
  await page.goto(`/p/${project.slug}/settings`)

  await page.getByRole("combobox", { name: "Project lead" }).click()
  // Whoever makes a project leads it at first.
  await page.getByRole("option", { name: "No lead", exact: true }).click()
  await expect(page.getByText("Saved", { exact: true })).toBeVisible()

  await page.getByRole("button", { name: /^Role of everyone else in the workspace/ }).click()
  await page.getByRole("option", { name: "Viewer", exact: true }).click()
  await expect(page.getByText("Role changed")).toBeVisible()

  const saved = await api<{ leadUserId: string | null; memberRole: string }>(
    page.request,
    "GET",
    `/api/projects/${project.id}`,
  )
  expect(saved.leadUserId).toBeNull()
  expect(saved.memberRole).toBe("viewer")
})

test("a second board is made, switched to from the board, renamed, restricted and deleted", async ({
  page,
}) => {
  const project = await api<{ id: string; slug: string }>(page.request, "POST", "/api/projects", {
    name: unique("Two boards"),
  })
  await page.goto(`/p/${project.slug}/settings`)
  const boards = page.getByRole("table", { name: "Boards" })
  await page.getByRole("button", { name: "New board", exact: true }).click()
  const create = page.getByRole("dialog", { name: "New board" })
  await create.getByLabel("Board name").fill("Roadmap")
  await create.getByRole("button", { name: "Create board" }).click()
  await expect(boards.getByText("Roadmap", { exact: true })).toBeVisible()
  // The new board's row takes the focus.
  await expect(
    boards.getByRole("row").filter({ hasText: "Roadmap" }).locator(":focus"),
  ).toHaveCount(1)

  // The board's trail switches to it, and the address keeps it.
  await page.goto(`/p/${project.slug}/board`)
  await page.getByRole("button", { name: /Switch board/ }).click()
  await page.getByRole("menuitemradio", { name: "Roadmap" }).click()
  await expect(page).toHaveURL(/board=/)
  await expect(page.getByRole("button", { name: /^Roadmap Switch board/ })).toBeVisible()
  await page.reload()
  await expect(page.getByRole("button", { name: /^Roadmap Switch board/ })).toBeVisible()
  // The palette offers the other board once, under one id.
  await page.keyboard.press("Control+k")
  const other = page.getByRole("option", { name: /^Open the board / })
  await expect(other).toHaveCount(1)
  await page.keyboard.press("Escape")

  // A phone shows no trail: the project's name in its top bar opens the boards.
  await page.setViewportSize({ width: 375, height: 812 })
  const phoneSwitch = page.getByRole("button", { name: /Switch board$/ })
  await expect(phoneSwitch).toHaveCount(1)
  // The open board's name shows under the project's.
  await expect(phoneSwitch.getByText("Roadmap", { exact: true })).toBeVisible()
  await phoneSwitch.click()
  await expect(page.getByRole("menuitemradio", { name: "Roadmap" })).toHaveAttribute(
    "aria-checked",
    "true",
  )
  await page.getByRole("menuitemradio").filter({ hasNotText: "Roadmap" }).click()
  await expect(page).not.toHaveURL(/board=/)
  await page.setViewportSize({ width: 1280, height: 720 })

  await page.goto(`/p/${project.slug}/settings`)
  await page.getByRole("button", { name: "More actions: Roadmap", exact: true }).click()
  await page.getByRole("menuitem", { name: "Rename", exact: true }).click()
  const rename = page.getByRole("dialog", { name: "Rename Roadmap" })
  await rename.getByLabel("Board name").fill("Later")
  await rename.getByRole("button", { name: "Rename", exact: true }).click()
  await expect(boards.getByText("Later", { exact: true })).toBeVisible()

  await boards.getByRole("switch", { name: "Restrict Later" }).press("Space")
  await expect(page.getByText("Board restricted")).toBeVisible()
  await page.getByRole("button", { name: "More actions: Later", exact: true }).click()
  await page.getByRole("menuitem", { name: "Who may see it", exact: true }).click()
  await expect(page.getByRole("dialog", { name: "Who may see Later" })).toBeVisible()
  // Its person picker has the focus, its list closed: one Escape closes the dialog.
  await expect(page.getByRole("combobox", { name: "Add a person or team" })).toBeFocused()
  await expect(page.getByRole("listbox")).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(page.getByRole("dialog", { name: "Who may see Later" })).toBeHidden()

  await page.getByRole("button", { name: "More actions: Later", exact: true }).click()
  await page.getByRole("menuitem", { name: "Delete board", exact: true }).click()
  await page
    .getByRole("alertdialog", { name: "Delete the board Later?" })
    .getByRole("button", { name: "Delete board" })
    .click()
  await expect(boards.getByText("Later", { exact: true })).toHaveCount(0)
})

test("labels: each new one takes a free name and its own colour, and its name the focus", async ({
  page,
}) => {
  const project = await api<{ id: string; slug: string }>(page.request, "POST", "/api/projects", {
    name: unique("Labelled project"),
  })
  await page.goto(`/p/${project.slug}/settings`)
  const add = page.getByRole("button", { name: "Add label" })
  await add.click()
  await expect(page.getByLabel("Name of the label New label")).toBeFocused()
  await add.click()
  await expect(page.getByLabel("Name of the label New label 2")).toBeFocused()
  const labels = await api<ReadonlyArray<{ name: string; color: string }>>(
    page.request,
    "GET",
    `/api/projects/${project.id}/labels`,
  )
  expect(labels.map((label) => label.name).toSorted()).toEqual(["New label", "New label 2"])
  expect(new Set(labels.map((label) => label.color)).size).toBe(2)
  // Renamed with Enter, the new label's name keeps the focus while the rows are drawn again.
  await page.keyboard.press("End")
  await page.keyboard.type(" B")
  await page.keyboard.press("Enter")
  await expect(page.getByText("Label saved")).toBeVisible()
  await expect(page.getByLabel("Name of the label New label 2 B")).toBeFocused()
})

test("a person given less than the workspace gives them is told their role adds nothing", async ({
  page,
  browser,
}) => {
  const someone = await anotherMember(page, browser)
  await someone.context.close()
  const project = await api<{ id: string; slug: string }>(page.request, "POST", "/api/projects", {
    name: unique("Viewer project"),
  })
  await page.goto(`/p/${project.slug}/settings`)
  // Workspace roles read as Members writes them.
  await expect(page.getByRole("cell", { name: /^Member , Workspace role/ })).toBeVisible()
  await page.getByRole("combobox", { name: "Add a person or team" }).fill("Someone")
  await page
    .getByRole("option", { name: /Someone/ })
    .first()
    .click()
  await page.getByRole("button", { name: /^Role (Viewer|Commenter|Editor|Manager)$/ }).click()
  await page.getByRole("option", { name: "Viewer", exact: true }).click()
  await page.getByRole("button", { name: "Add", exact: true }).click()
  await expect(
    page.getByText("Editor through the workspace role Member: this role adds nothing"),
  ).toBeVisible()
  // The new row takes the focus, not the page.
  await expect(
    page
      .getByRole("table", { name: "People and teams" })
      .getByRole("row")
      .filter({ hasText: "Someone" })
      .locator(":focus"),
  ).toHaveCount(1)
})

test("settings read again leave the row someone is typing in", async ({ page }) => {
  const project = await api<{ id: string; slug: string; defaultBoardId: string }>(
    page.request,
    "POST",
    "/api/projects",
    { name: unique("Read again") },
  )
  await page.goto(`/p/${project.slug}/settings`)
  const name = page.getByLabel(/^Name of column 1 \(Backlog\)$/)
  await name.click()
  await page.keyboard.press("End")
  await page.keyboard.type(" and ide")
  // Someone adds a column meanwhile: the list is read again.
  const listed = page.waitForResponse((response) =>
    response.url().endsWith(`/projects/${project.id}/boards`),
  )
  await api(page.request, "POST", `/api/boards/${project.defaultBoardId}/columns`, {
    name: "Someone's",
    category: "todo",
  })
  await listed
  await expect(page.getByLabel(/\(Someone's\)$/)).toBeVisible()
  await expect(name).toBeFocused()
  await page.keyboard.type("as")
  await expect(name).toHaveValue("Backlog and ideas")
})

test("moving a column keeps the focus on its button and says where it went", async ({ page }) => {
  const project = await api<{ id: string; slug: string }>(page.request, "POST", "/api/projects", {
    name: unique("Columns project"),
  })
  await page.goto(`/p/${project.slug}/settings`)
  const right = page.getByRole("button", { name: "Move Backlog right", exact: true })
  await right.focus()
  await page.keyboard.press("Enter")
  await expect(page.getByText(/^Backlog moved to position 2 of \d+$/)).toBeVisible()
  await expect(page.getByRole("button", { name: "Move Backlog right", exact: true })).toBeFocused()
  // A rename saved with Enter keeps the focus on the name, not the page.
  const name = page.getByLabel(/^Name of column 2 \(Backlog\)$/)
  await name.click()
  await page.keyboard.press("End")
  await page.keyboard.type(" R")
  await page.keyboard.press("Enter")
  await expect(page.getByText("Column saved")).toBeVisible()
  await expect(page.getByLabel(/^Name of column 2 \(Backlog R\)$/)).toBeFocused()
})

test("a role a person also has through a team says the team's wider one wins", async ({
  page,
  browser,
}) => {
  const someone = await anotherMember(page, browser)
  const { userId } = await api<{ userId: string }>(someone.context.request, "GET", "/api/me")
  await someone.context.close()
  const teamName = unique("Wide team")
  const team = await api<{ id: string }>(page.request, "POST", "/api/teams", {
    name: teamName,
    slug: teamName.toLowerCase().replaceAll(" ", "-"),
  })
  await api(page.request, "POST", "/api/teams/members", { teamId: team.id, userId, role: "member" })
  const project = await api<{ id: string; slug: string }>(page.request, "POST", "/api/projects", {
    name: unique("Team project"),
  })
  // Everyone else in the workspace sees only: the team's Manager is the widest grant.
  await api(page.request, "POST", `/api/projects/${project.id}/access`, {
    principalType: "role",
    principalId: "member",
    role: "viewer",
  })
  await api(page.request, "POST", `/api/projects/${project.id}/access`, {
    principalType: "team",
    principalId: team.id,
    role: "manager",
  })
  await api(page.request, "POST", `/api/projects/${project.id}/access`, {
    principalType: "user",
    principalId: userId,
    role: "commenter",
  })
  await page.goto(`/p/${project.slug}/settings`)
  await expect(
    page.getByText(`Manager through the team ${teamName}: this role adds nothing`),
  ).toBeVisible()
})
