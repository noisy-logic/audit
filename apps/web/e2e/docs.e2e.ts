import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test"
import { OWNER_STATE, api, paragraph, randomProjectKey, unique } from "./helpers.ts"

test.use({ storageState: OWNER_STATE })

interface ProjectDetail {
  readonly id: string
  readonly key: string
}
interface CreatedDoc {
  readonly id: string
  readonly title: string
}

const MEMBER_PASSWORD = "a member password 123"

/** A fresh project with a unique key, created by the signed-in owner of `page`. */
const createProject = async (page: Page) => {
  const key = randomProjectKey()
  const project = await api<ProjectDetail>(page.request, "POST", "/api/projects", {
    key,
    name: unique("Docs project"),
  })
  return { key, id: project.id }
}

const createDoc = async (page: Page, parentId: string, title: string) =>
  api<CreatedDoc>(page.request, "POST", "/api/docs", { parentId, title })

/** Invites a member through the admin console and signs them in in a fresh browser context. */
const newMember = async (owner: Page, browser: Browser): Promise<BrowserContext> => {
  const email = `${unique("member").replaceAll(" ", ".")}@e2e.test`
  await owner.goto("/admin/invites")
  await owner.getByLabel("Email", { exact: true }).fill(email)
  await owner.getByRole("button", { name: "Create invite", exact: true }).click()
  const inviteUrl = await owner.getByLabel("Invite link", { exact: true }).inputValue()
  const context = await browser.newContext()
  const guest = await context.newPage()
  await guest.goto(inviteUrl)
  await guest.getByLabel("Your name", { exact: true }).fill("Mona Member")
  await guest.getByLabel("Password", { exact: true }).fill(MEMBER_PASSWORD)
  await guest.getByRole("button", { name: "Create account and join", exact: true }).click()
  await expect(guest).toHaveURL(/\/$/)
  return context
}

/** Opens the doc header "Actions for …" menu and returns the menu locator. */
const openDocActions = async (page: Page, title: string) => {
  await page
    .getByRole("button", { name: `Actions for ${title}`, exact: true })
    .last()
    .click()
  return page.getByRole("menu")
}

test("two sessions editing the same doc see each other's text", async ({ page, browser }) => {
  const key = randomProjectKey()
  const project = await api<ProjectDetail>(page.request, "POST", "/api/projects", {
    key,
    name: unique("Docs project"),
  })
  const doc = await api<CreatedDoc>(page.request, "POST", "/api/docs", {
    parentId: project.id,
    title: unique("Co-edit"),
  })
  const path = `/p/${key}/docs/${doc.id}`

  const first = await browser.newContext({ storageState: OWNER_STATE })
  const second = await browser.newContext({ storageState: OWNER_STATE })
  try {
    const a = await first.newPage()
    const b = await second.newPage()
    await a.goto(path)
    await b.goto(path)

    const editorA = a.locator(".ProseMirror").first()
    const editorB = b.locator(".ProseMirror").first()
    await expect(editorA).toBeVisible()
    await expect(editorB).toBeVisible()

    const fromA = unique("typed in A")
    await editorA.click()
    await a.keyboard.type(fromA)
    await expect(editorB).toContainText(fromA, { timeout: 20_000 })

    const fromB = unique("typed in B")
    await editorB.click()
    await b.keyboard.press("End")
    await b.keyboard.type(` ${fromB}`)
    await expect(editorA).toContainText(fromB, { timeout: 20_000 })
  } finally {
    await first.close()
    await second.close()
  }
})

test("a member deletes their own doc, but not one created by the owner", async ({
  page,
  browser,
}) => {
  const project = await createProject(page)
  const ownerDoc = await createDoc(page, project.id, unique("Owner doc"))
  const member = await newMember(page, browser)
  try {
    const memberPage = await member.newPage()
    const memberDoc = await createDoc(memberPage, project.id, unique("Member doc"))

    await memberPage.goto(`/p/${project.key}/docs/${memberDoc.id}`)
    const menu = await openDocActions(memberPage, memberDoc.title)
    await menu.getByRole("menuitem", { name: "Delete", exact: true }).click()
    await memberPage
      .getByRole("alertdialog")
      .getByRole("button", { name: "Delete", exact: true })
      .click()
    await expect(memberPage).not.toHaveURL(new RegExp(memberDoc.id))

    await memberPage.goto(`/p/${project.key}/docs/${ownerDoc.id}`)
    await openDocActions(memberPage, ownerDoc.title)
    await expect(memberPage.getByRole("menuitem", { name: /^Delete/ })).toHaveAttribute(
      "aria-disabled",
      "true",
    )
    await expect(
      memberPage.getByText("Only the creator or a manager can delete this doc"),
    ).toBeVisible()
  } finally {
    await member.close()
  }
})

test("an owner deletes a doc a member created inside a project", async ({ page, browser }) => {
  const project = await createProject(page)
  const member = await newMember(page, browser)
  let memberDocId = ""
  let memberDocTitle = ""
  try {
    const memberPage = await member.newPage()
    const memberDoc = await createDoc(memberPage, project.id, unique("Member's doc"))
    memberDocId = memberDoc.id
    memberDocTitle = memberDoc.title
  } finally {
    await member.close()
  }

  await page.goto(`/p/${project.key}/docs/${memberDocId}`)
  const menu = await openDocActions(page, memberDocTitle)
  await menu.getByRole("menuitem", { name: "Delete", exact: true }).click()
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete", exact: true }).click()
  await expect(page).not.toHaveURL(new RegExp(memberDocId))
})

test("typing [[ links another doc, and the chip opens it", async ({ page }) => {
  const project = await createProject(page)
  const target = await createDoc(page, project.id, unique("Linked target"))
  const source = await createDoc(page, project.id, unique("Linking source"))

  await page.goto(`/p/${project.key}/docs/${source.id}`)
  const editor = page.locator(".ProseMirror").first()
  await expect(editor).toBeVisible()
  await editor.click()
  await page.keyboard.type("See [[Linked target")
  await page
    .getByRole("listbox", { name: "Link", exact: true })
    .getByRole("option", { name: target.title })
    .first()
    .click()

  // Live preview: the line holding the caret shows the link as its source; off it, as a chip.
  await expect(editor).toContainText(`[[${target.title}]]`, { useInnerText: true })
  await page.keyboard.press("Enter")
  const chip = editor.locator("a[data-link-chip]", { hasText: target.title }).first()
  await expect(chip).toBeVisible()
  await chip.click()
  await expect(page).toHaveURL(new RegExp(`/p/${project.key}/docs/${target.id}$`))
})

test("a heading shows in the outline and clicking it scrolls to it", async ({ page }) => {
  const project = await createProject(page)
  const doc = await createDoc(page, project.id, unique("Outline doc"))
  const heading = unique("Section heading")

  await page.goto(`/p/${project.key}/docs/${doc.id}`)
  const editor = page.locator(".ProseMirror").first()
  await editor.click()
  await page.keyboard.press("End")
  await page.keyboard.press("Enter")
  await page.keyboard.type(`# ${heading}`)

  await expect(editor.getByRole("heading", { name: heading })).toBeVisible()
  await page.getByRole("tab", { name: "Outline", exact: true }).click()
  const outline = page.getByRole("navigation", { name: "Outline", exact: true })
  const entry = outline.getByRole("button", { name: heading, exact: true })
  await expect(entry).toBeVisible({ timeout: 10_000 })
  await entry.click()
  await expect(editor.getByRole("heading", { name: heading })).toBeInViewport()
})

test("open to the side shows two editors, and close split leaves one", async ({ page }) => {
  const project = await createProject(page)
  const main = await createDoc(page, project.id, unique("Main pane"))
  const side = await createDoc(page, project.id, unique("Side pane"))

  await page.goto(`/p/${project.key}/docs/${main.id}`)
  await expect(page.locator(".ProseMirror").first()).toBeVisible()
  await page
    .getByTestId("docs-tree")
    .getByRole("button", { name: `Actions for ${side.title}`, exact: true })
    .click()
  await page.getByRole("menuitem", { name: /^Open to the side/ }).click()
  await expect(page.locator(".ProseMirror")).toHaveCount(2)

  await page.getByRole("button", { name: "Close split", exact: true }).click()
  await expect(page.locator(".ProseMirror")).toHaveCount(1)
})

test("Ctrl+E toggles the editor between editing and reading", async ({ page }) => {
  const project = await createProject(page)
  const doc = await createDoc(page, project.id, unique("Mode doc"))

  await page.goto(`/p/${project.key}/docs/${doc.id}`)
  const editor = page.locator(".ProseMirror").first()
  await expect(editor).toHaveAttribute("contenteditable", "true")
  await editor.click()

  await page.keyboard.press("Control+e")
  await expect(editor).toHaveAttribute("contenteditable", "false")

  await page.keyboard.press("Control+e")
  await expect(editor).toHaveAttribute("contenteditable", "true")
})

test("Ctrl+. hides the sidebar and tree, and Escape restores them", async ({ page }) => {
  const project = await createProject(page)
  const doc = await createDoc(page, project.id, unique("Focus doc"))

  await page.goto(`/p/${project.key}/docs/${doc.id}`)
  const tree = page.getByRole("tree", { name: "Documents", exact: true })
  await expect(tree).toBeVisible()
  const editor = page.locator(".ProseMirror").first()
  await editor.click()

  await page.keyboard.press("Control+.")
  await expect(tree).toBeHidden()

  await page.keyboard.press("Escape")
  await expect(tree).toBeVisible()
})

test("dragging a folder with its selected child moves only the folder, child inside", async ({
  page,
}) => {
  const project = await createProject(page)
  const folder = await createDoc(page, project.id, unique("Folder"))
  const child = await createDoc(page, folder.id, unique("Child"))
  const target = await createDoc(page, project.id, unique("Target"))

  await page.goto(`/p/${project.key}/docs/${target.id}`)
  const tree = page.getByRole("tree", { name: "Documents", exact: true })
  const row = (title: string) =>
    tree.getByRole("treeitem", { name: title, exact: true }).getByRole("link", {
      name: title,
      exact: true,
    })
  await row(folder.title).click({ modifiers: ["Alt"] })
  await row(child.title).click({ modifiers: ["Shift"] })
  await expect(tree.getByRole("treeitem", { selected: true })).toHaveCount(2)

  // Drag the folder onto the middle of the target row.
  const from = (await row(folder.title).boundingBox())!
  const to = (await tree.getByRole("treeitem", { name: target.title, exact: true }).boundingBox())!
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2 + 10, { steps: 5 })
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 })
  await page.mouse.up()

  await expect
    .poll(
      async () =>
        (await api<{ parentId: string }>(page.request, "GET", `/api/docs/${folder.id}`)).parentId,
    )
    .toBe(target.id)
  const moved = await api<{ parentId: string }>(page.request, "GET", `/api/docs/${child.id}`)
  expect(moved.parentId).toBe(folder.id)
})

test("dragging two selected docs moves both, in order, as one change", async ({ page }) => {
  const project = await createProject(page)
  const first = await createDoc(page, project.id, unique("First"))
  const second = await createDoc(page, project.id, unique("Second"))
  const target = await createDoc(page, project.id, unique("Target"))

  await page.goto(`/p/${project.key}/docs/${target.id}`)
  const tree = page.getByRole("tree", { name: "Documents", exact: true })
  const row = (title: string) =>
    tree.getByRole("treeitem", { name: title, exact: true }).getByRole("link", {
      name: title,
      exact: true,
    })
  await row(first.title).click({ modifiers: ["Alt"] })
  await row(second.title).click({ modifiers: ["Alt"] })

  const from = (await row(first.title).boundingBox())!
  const to = (await tree.getByRole("treeitem", { name: target.title, exact: true }).boundingBox())!
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2 + 10, { steps: 5 })
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 })
  await page.mouse.up()

  await expect
    .poll(async () =>
      (
        await api<ReadonlyArray<{ id: string; parentId: string }>>(
          page.request,
          "GET",
          `/api/projects/${project.id}/docs`,
        )
      )
        .filter((doc) => doc.parentId === target.id)
        .map((doc) => doc.id),
    )
    .toEqual([first.id, second.id])
})

test("opening a note from the tree or a tab focuses it, and docs shortcuts work from the page", async ({
  page,
}) => {
  const project = await createProject(page)
  const first = await createDoc(page, project.id, unique("Focus one"))
  const second = await createDoc(page, project.id, unique("Focus two"))

  await page.goto(`/p/${project.key}/docs/${first.id}`)
  const tree = page.getByRole("tree", { name: "Documents", exact: true })
  const editor = page.locator(".ProseMirror").first()
  await expect(editor).toHaveAttribute("contenteditable", "true")

  // Enter on a tree row opens the note with focus in its text.
  await tree.getByRole("treeitem", { name: second.title, exact: true }).focus()
  await page.keyboard.press("Enter")
  await expect(page).toHaveURL(new RegExp(second.id))
  await expect(page.locator(".ProseMirror:focus")).toHaveCount(1)

  // Enter on a tab does the same. Ctrl/⌘-click opens the first note in a tab of its own.
  await tree
    .getByRole("link", { name: first.title, exact: true })
    .click({ modifiers: ["ControlOrMeta"] })
  await expect(page).toHaveURL(new RegExp(first.id))
  const tabs = page.getByRole("navigation", { name: "Open documents" })
  await tabs.getByRole("link", { name: second.title }).focus()
  await page.keyboard.press("Enter")
  await expect(page).toHaveURL(new RegExp(second.id))
  await expect(page.locator(".ProseMirror:focus")).toHaveCount(1)

  // Escape in the find bar returns to the note.
  await page.keyboard.press("ControlOrMeta+f")
  await expect(page.getByRole("searchbox", { name: "Find" })).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(page.locator(".ProseMirror:focus")).toHaveCount(1)

  // From the page itself, Ctrl+E still switches to reading and back.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press("ControlOrMeta+e")
  await expect(editor).toHaveAttribute("contenteditable", "false")
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press("ControlOrMeta+e")
  await expect(editor).toHaveAttribute("contenteditable", "true")
})

test("a new note's title, Enter and typing straight away save both, with no conflict", async ({
  page,
}) => {
  const project = await createProject(page)
  const doc = await createDoc(page, project.id, unique("Before new"))
  await page.goto(`/p/${project.key}/docs/${doc.id}`)
  await page.locator(".ProseMirror").first().click()

  await page.keyboard.press("ControlOrMeta+Alt+n")
  const title = page.getByRole("textbox", { name: "Document title" })
  await expect(title).toBeFocused()
  const name = unique("Quick note")
  await page.keyboard.type(name)
  await page.keyboard.press("Enter")
  await page.keyboard.type("First line typed at once")

  await expect(page.locator(".ProseMirror").first()).toContainText("First line typed at once")
  await expect(
    page.getByText("That conflicts with the current data", { exact: false }),
  ).toHaveCount(0)
  await expect
    .poll(async () =>
      (
        await api<ReadonlyArray<{ title: string }>>(
          page.request,
          "GET",
          `/api/projects/${project.id}/docs`,
        )
      ).map((row) => row.title),
    )
    .toContain(name)
  await page.waitForTimeout(1500)
  await expect(
    page.getByText("That conflicts with the current data", { exact: false }),
  ).toHaveCount(0)
})

test("a project doc opened at /docs/<id> moves to its project address; ?template= leaves after use", async ({
  page,
}) => {
  const project = await createProject(page)
  const doc = await createDoc(page, project.id, unique("Canonical doc"))
  await page.goto(`/docs/${doc.id}`)
  await expect(page).toHaveURL(new RegExp(`/p/${project.key}/docs/${doc.id}$`))

  const fresh = await createDoc(page, project.id, unique("Meeting from template"))
  await page.goto(`/p/${project.key}/docs/${fresh.id}?template=meeting-notes`)
  await expect(page.locator(".ProseMirror").first().locator("h2").first()).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`/p/${project.key}/docs/${fresh.id}$`))
})

test("?comment=<id> opens the Comments panel on that comment and leaves the URL", async ({
  page,
}) => {
  const project = await createProject(page)
  const doc = await createDoc(page, project.id, unique("Commented doc"))
  const text = unique("the linked comment")
  const comment = await api<{ readonly id: string }>(
    page.request,
    "POST",
    `/api/docs/${doc.id}/comments`,
    { body: paragraph(text) },
  )
  await page.goto(`/p/${project.key}/docs/${doc.id}?comment=${comment.id}`)
  const target = page.locator(`[data-comment-id="${comment.id}"]`)
  await expect(target).toContainText(text)
  await expect(target).toBeFocused()
  await expect(target).toBeInViewport()
  await expect(page).toHaveURL(new RegExp(`/p/${project.key}/docs/${doc.id}$`))
})

test("the breadcrumb leaves the note's name to its tab and title, and keeps the doc switcher", async ({
  page,
}) => {
  const project = await createProject(page)
  const doc = await createDoc(page, project.id, unique("Named once"))
  const sibling = await createDoc(page, project.id, unique("Beside it"))
  await page.goto(`/p/${project.key}/docs/${doc.id}`)
  const crumbs = page.getByRole("navigation", { name: "Breadcrumb", exact: true })
  await expect(crumbs.getByRole("link", { name: "Docs" })).toBeVisible()
  await expect(crumbs).not.toContainText(doc.title)
  await crumbs.getByRole("button", { name: "Switch to a doc in this folder" }).click()
  await page.getByRole("menuitem", { name: sibling.title }).click()
  await expect(page).toHaveURL(new RegExp(`/docs/${sibling.id}$`))
})

test("the docs tree is one tab stop with the tree keys, and focus stays on its rows", async ({
  page,
}) => {
  const project = await createProject(page)
  const folder = await createDoc(page, project.id, unique("Keys folder"))
  const child = await createDoc(page, folder.id, unique("Keys child"))
  const zulu = await createDoc(page, project.id, unique("Zulu note"))
  const last = await createDoc(page, project.id, unique("Keys last"))

  await page.goto(`/p/${project.key}/docs`)
  const tree = page.getByRole("tree", { name: "Documents", exact: true })
  const item = (title: string) => tree.getByRole("treeitem", { name: title, exact: true })
  await expect(item(child.title)).toBeVisible()

  // One stop: a single row is tabbable and nothing inside the rows is.
  await expect(tree.locator('[tabindex="0"]')).toHaveCount(1)
  await expect(
    tree.locator('a[href]:not([tabindex="-1"]), button:not([tabindex="-1"])'),
  ).toHaveCount(0)

  await item(folder.title).focus()
  await page.keyboard.press("ArrowDown")
  await expect(item(child.title)).toBeFocused()
  await page.keyboard.press("ArrowLeft")
  await expect(item(folder.title)).toBeFocused()
  await page.keyboard.press("ArrowLeft")
  await expect(item(folder.title)).toHaveAttribute("aria-expanded", "false")
  await expect(item(child.title)).toHaveCount(0)
  await page.keyboard.press("ArrowRight")
  await expect(item(folder.title)).toHaveAttribute("aria-expanded", "true")
  await page.keyboard.press("ArrowRight")
  await expect(item(child.title)).toBeFocused()
  await page.keyboard.press("End")
  await expect(item(last.title)).toBeFocused()
  await page.keyboard.press("Home")
  await expect(item(folder.title)).toBeFocused()
  // Typing finds a row by the start of its name; the same letter again moves to the next match.
  await page.keyboard.type("zu")
  await expect(item(zulu.title)).toBeFocused()
  await page.keyboard.press("Home")
  await page.keyboard.type("k")
  await expect(item(child.title)).toBeFocused()
  await page.keyboard.type("k")
  await expect(item(last.title)).toBeFocused()

  // Space selects, Shift+arrow extends, Escape clears.
  await page.keyboard.press("Home")
  await page.keyboard.press("Space")
  await expect(item(folder.title)).toHaveAttribute("aria-selected", "true")
  await page.keyboard.press("Shift+ArrowDown")
  await expect(tree.getByRole("treeitem", { selected: true })).toHaveCount(2)
  await page.keyboard.press("Escape")
  await expect(tree.getByRole("treeitem", { selected: true })).toHaveCount(0)

  // F2 renames in place; focus comes back to the renamed row.
  await item(last.title).focus()
  await page.keyboard.press("F2")
  const renamed = unique("Keys renamed")
  await expect(tree.getByRole("textbox", { name: "Rename document" })).toBeFocused()
  await page.keyboard.press("ControlOrMeta+a")
  await page.keyboard.type(renamed)
  await page.keyboard.press("Enter")
  await expect(item(renamed)).toBeFocused()

  // Delete asks first, then focus moves to the row at its place.
  await page.keyboard.press("Delete")
  const confirm = page.getByRole("alertdialog")
  await confirm.getByRole("button", { name: "Delete", exact: true }).click()
  await expect(item(renamed)).toHaveCount(0)
  await expect(tree.getByRole("treeitem").and(page.locator(":focus"))).toHaveCount(1)

  // Enter opens the focused doc.
  await item(zulu.title).focus()
  await page.keyboard.press("Enter")
  await expect(page).toHaveURL(new RegExp(zulu.id))

  // Loading a doc leaves focus alone, and its row is the tree's tab stop.
  await page.reload()
  await expect(item(zulu.title)).toHaveAttribute("aria-current", "page")
  await expect(tree.locator(":focus")).toHaveCount(0)
  await expect(item(zulu.title)).toHaveAttribute("tabindex", "0")
})
