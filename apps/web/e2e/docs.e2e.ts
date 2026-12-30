import { expect, test, type Page } from "@playwright/test"
import { BASE_URL, OWNER_STATE, anotherMember, api, paragraph, unique } from "./helpers.ts"

test.use({ storageState: OWNER_STATE })

interface ProjectDetail {
  readonly id: string
  readonly slug: string
}
interface CreatedDoc {
  readonly id: string
  readonly title: string
}

/** A fresh project with a unique name, created by the signed-in owner of `page`. */
const createProject = async (page: Page) => {
  const project = await api<ProjectDetail>(page.request, "POST", "/api/projects", {
    name: unique("Docs project"),
  })
  return { slug: project.slug, id: project.id }
}

const createDoc = async (page: Page, parentId: string, title: string) =>
  api<CreatedDoc>(page.request, "POST", "/api/docs", { parentId, title })

/** A folder of the explorer, as in Obsidian: docs nest in folders, never in other docs. */
const createFolder = async (page: Page, parentId: string, title: string) =>
  api<CreatedDoc>(page.request, "POST", "/api/folders", { parentId, title })

/** Opens the doc header "Actions for …" menu and returns the menu locator. */
const openDocActions = async (page: Page, title: string) => {
  await page
    .getByRole("button", { name: `Actions for ${title}`, exact: true })
    .last()
    .click()
  return page.getByRole("menu")
}

test("two sessions editing the same doc see each other's text", async ({ page, browser }) => {
  const project = await api<ProjectDetail>(page.request, "POST", "/api/projects", {
    name: unique("Docs project"),
  })
  const doc = await api<CreatedDoc>(page.request, "POST", "/api/docs", {
    parentId: project.id,
    title: unique("Co-edit"),
  })
  const path = `/p/${project.slug}/docs/${doc.id}`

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
  const { context: member } = await anotherMember(page, browser)
  try {
    const memberPage = await member.newPage()
    const memberDoc = await createDoc(memberPage, project.id, unique("Member doc"))

    await memberPage.goto(`/p/${project.slug}/docs/${memberDoc.id}`)
    const menu = await openDocActions(memberPage, memberDoc.title)
    await menu.getByRole("menuitem", { name: "Delete", exact: true }).click()
    await memberPage
      .getByRole("alertdialog")
      .getByRole("button", { name: "Delete", exact: true })
      .click()
    await expect(memberPage).not.toHaveURL(new RegExp(memberDoc.id))

    await memberPage.goto(`/p/${project.slug}/docs/${ownerDoc.id}`)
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
  const { context: member } = await anotherMember(page, browser)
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

  await page.goto(`/p/${project.slug}/docs/${memberDocId}`)
  const menu = await openDocActions(page, memberDocTitle)
  await menu.getByRole("menuitem", { name: "Delete", exact: true }).click()
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete", exact: true }).click()
  await expect(page).not.toHaveURL(new RegExp(memberDocId))
})

test("a heading shows in the outline and clicking it scrolls to it", async ({ page }) => {
  const project = await createProject(page)
  const doc = await createDoc(page, project.id, unique("Outline doc"))
  const heading = unique("Section heading")

  await page.goto(`/p/${project.slug}/docs/${doc.id}`)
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

  await page.goto(`/p/${project.slug}/docs/${main.id}`)
  await expect(page.locator(".ProseMirror").first()).toBeVisible()
  await page
    .getByRole("tree", { name: "Docs", exact: true })
    .getByRole("button", { name: `Actions for ${side.title}`, exact: true })
    .click()
  await page.getByRole("menuitem", { name: /^Open to the side/ }).click()
  await expect(page.locator(".ProseMirror")).toHaveCount(2)

  await page.getByRole("button", { name: "Close split", exact: true }).click()
  await expect(page.locator(".ProseMirror")).toHaveCount(1)
})

for (const width of [1024, 375]) {
  test(`below 1280 px the side pane opens over the doc and closes again at ${width} px, by mouse, keyboard and touch`, async ({
    page,
    browser,
  }) => {
    const project = await createProject(page)
    const doc = await createDoc(page, project.id, unique("Narrow side"))
    for (const input of ["mouse", "keyboard", "touch"] as const) {
      const context = await browser.newContext({
        storageState: OWNER_STATE,
        viewport: { width, height: 800 },
        hasTouch: input === "touch",
      })
      try {
        const narrow = await context.newPage()
        await narrow.goto(`/p/${project.slug}/docs/${doc.id}`)
        await expect(narrow.locator(".ProseMirror").first()).toBeVisible()
        const pane = narrow.getByRole("complementary", { name: "Side pane", exact: true })
        await expect(pane).toBeHidden()
        const show = narrow.getByRole("button", { name: "Show side pane", exact: true })

        if (input === "mouse") await show.click()
        else if (input === "touch") await show.tap()
        else {
          await show.focus()
          await narrow.keyboard.press("Enter")
          await expect(pane).toBeFocused()
        }
        await expect(pane).toBeInViewport()
        await expect(pane.getByRole("tab", { name: "Outline", exact: true })).toBeVisible()

        // The pane closes by the backdrop beside it, over the app's sidebar too, or by Escape,
        // which gives focus back.
        if (input === "mouse") await narrow.mouse.click(8, 400)
        else if (input === "touch") await narrow.touchscreen.tap(8, 400)
        else {
          await pane.getByRole("tab", { name: "Outline", exact: true }).focus()
          await narrow.keyboard.press("Escape")
          await expect(show).toBeFocused()
        }
        await expect(pane).toBeHidden()
        await expect(show).toHaveAttribute("aria-expanded", "false")
      } finally {
        await context.close()
      }
    }
  })
}

test("Ctrl+E toggles the editor between editing and reading", async ({ page }) => {
  const project = await createProject(page)
  const doc = await createDoc(page, project.id, unique("Mode doc"))

  await page.goto(`/p/${project.slug}/docs/${doc.id}`)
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

  await page.goto(`/p/${project.slug}/docs/${doc.id}`)
  const tree = page.getByRole("tree", { name: "Docs", exact: true })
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
  const folder = await createFolder(page, project.id, unique("Folder"))
  const child = await createDoc(page, folder.id, unique("Child"))
  const target = await createFolder(page, project.id, unique("Target"))

  await page.goto(`/p/${project.slug}/docs/${target.id}`)
  const tree = page.getByRole("tree", { name: "Docs", exact: true })
  const row = (title: string) =>
    tree.getByRole("treeitem", { name: title, exact: true }).getByRole("link", {
      name: title,
      exact: true,
    })
  // Folders start closed, as in Obsidian: a click opens it, then Alt adds it to the selection.
  await row(folder.title).click()
  await expect(row(child.title)).toBeVisible()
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
        (await api<{ parentId: string }>(page.request, "GET", `/api/folders/${folder.id}`))
          .parentId,
    )
    .toBe(target.id)
  const moved = await api<{ parentId: string }>(page.request, "GET", `/api/docs/${child.id}`)
  expect(moved.parentId).toBe(folder.id)
})

test("dragging two selected docs moves both, in order, as one change", async ({ page }) => {
  const project = await createProject(page)
  const first = await createDoc(page, project.id, unique("First"))
  const second = await createDoc(page, project.id, unique("Second"))
  const target = await createFolder(page, project.id, unique("Target"))

  await page.goto(`/p/${project.slug}/docs/${target.id}`)
  const tree = page.getByRole("tree", { name: "Docs", exact: true })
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
        await api<{ docs: ReadonlyArray<{ id: string; parentId: string }> }>(
          page.request,
          "GET",
          `/api/projects/${project.id}/docs`,
        )
      ).docs
        .filter((doc) => doc.parentId === target.id)
        .map((doc) => doc.id),
    )
    .toEqual([first.id, second.id])
})

test("a new note's title, Enter and typing straight away save both, with no conflict", async ({
  page,
}) => {
  const project = await createProject(page)
  const doc = await createDoc(page, project.id, unique("Before new"))
  await page.goto(`/p/${project.slug}/docs/${doc.id}`)
  await page.locator(".ProseMirror").first().click()

  await page.keyboard.press("ControlOrMeta+Alt+n")
  const title = page.getByRole("textbox", { name: "Doc title" })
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
        await api<{ docs: ReadonlyArray<{ title: string }> }>(
          page.request,
          "GET",
          `/api/projects/${project.id}/docs`,
        )
      ).docs.map((row) => row.title),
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
  await expect(page).toHaveURL(new RegExp(`/p/${project.slug}/docs/${doc.id}$`))
  // The page that asked for the editor's code is gone; the one after it still gets its editor.
  await expect(page.locator(".ProseMirror").first()).toHaveAttribute("contenteditable", "true")

  const fresh = await createDoc(page, project.id, unique("Meeting from template"))
  await page.goto(`/p/${project.slug}/docs/${fresh.id}?template=meeting-notes`)
  await expect(page.locator(".ProseMirror").first().locator("h2").first()).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`/p/${project.slug}/docs/${fresh.id}$`))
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
  await page.goto(`/p/${project.slug}/docs/${doc.id}?comment=${comment.id}`)
  const target = page.locator(`[data-comment-id="${comment.id}"]`)
  await expect(target).toContainText(text)
  await expect(target).toBeFocused()
  await expect(target).toBeInViewport()
  await expect(page).toHaveURL(new RegExp(`/p/${project.slug}/docs/${doc.id}$`))
})

test("the breadcrumb leaves the note's name to its tab and title, and keeps the doc switcher", async ({
  page,
}) => {
  const project = await createProject(page)
  const doc = await createDoc(page, project.id, unique("Named once"))
  const sibling = await createDoc(page, project.id, unique("Beside it"))
  await page.goto(`/p/${project.slug}/docs/${doc.id}`)
  const crumbs = page.getByRole("navigation", { name: "Breadcrumb", exact: true })
  await expect(crumbs.getByRole("link", { name: "Docs", exact: true })).toBeVisible()
  await expect(crumbs).not.toContainText(doc.title)
  await crumbs.getByRole("button", { name: "Switch to a doc in this folder" }).click()
  await page.getByRole("menuitem", { name: sibling.title }).click()
  await expect(page).toHaveURL(new RegExp(`/docs/${sibling.id}$`))
})

test("the docs tree is one tab stop with the tree keys, and focus stays on its rows", async ({
  page,
}) => {
  const project = await createProject(page)
  const folder = await createFolder(page, project.id, unique("Keys folder"))
  const child = await createDoc(page, folder.id, unique("Keys child"))
  const zulu = await createDoc(page, project.id, unique("Zulu note"))
  const last = await createDoc(page, project.id, unique("Keys last"))

  await page.goto(`/p/${project.slug}/docs`)
  const tree = page.getByRole("tree", { name: "Docs", exact: true })
  const item = (title: string) => tree.getByRole("treeitem", { name: title, exact: true })
  // Folders start closed, as in Obsidian.
  await expect(item(folder.title)).toHaveAttribute("aria-expanded", "false")

  // One stop: a single row is tabbable and nothing inside the rows is.
  await expect(tree.locator('[tabindex="0"]')).toHaveCount(1)
  await expect(
    tree.locator('a[href]:not([tabindex="-1"]), button:not([tabindex="-1"])'),
  ).toHaveCount(0)

  await item(folder.title).focus()
  await page.keyboard.press("ArrowRight")
  await expect(item(folder.title)).toHaveAttribute("aria-expanded", "true")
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
  await expect(tree.getByRole("textbox", { name: "Rename doc" })).toBeFocused()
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

test("right-clicking a doc tree row deletes the doc after confirmation", async ({ page }) => {
  const project = await api<ProjectDetail>(page.request, "POST", "/api/projects", {
    name: unique("Tree project"),
  })
  const title = unique("Tree doc")
  await api<CreatedDoc>(page.request, "POST", "/api/docs", { parentId: project.id, title })
  await page.goto(`/p/${project.slug}/docs`)

  const row = page.getByRole("treeitem", { name: title, exact: true })
  await expect(row).toBeVisible()
  await row.click({ button: "right" })
  await page.getByRole("menu").getByRole("menuitem", { name: "Delete", exact: true }).click()
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete", exact: true }).click()

  await expect(row).toHaveCount(0)
})

test("someone who may only read gets the text drawn without the editor", async ({
  page,
  browser,
}) => {
  const doc = await api<{ readonly id: string; readonly title: string }>(
    page.request,
    "POST",
    "/api/docs/import",
    {
      parentId: "018f0000-0000-7000-8000-000000000001",
      title: unique("Read only doc"),
      markdown: "## Plan\n\nFirst **draft** with a [[Missing note]].\n\n- [x] done\n",
    },
  )
  const post = (path: string, data: object) =>
    page.request.post(path, { data, headers: { origin: BASE_URL } })
  expect((await post(`/api/docs/${doc.id}/restricted`, { restricted: true })).ok()).toBe(true)
  const reader = await anotherMember(page, browser)
  try {
    const me = await api<{ readonly userId: string }>(reader.page.request, "GET", "/api/me")
    const granted = await post(`/api/docs/${doc.id}/access`, {
      principalType: "user",
      principalId: me.userId,
      role: "viewer",
    })
    expect(granted.ok()).toBe(true)
    await reader.page.goto(`/docs/${doc.id}`)
    const text = reader.page.locator("[data-doc-reader] .rich-text")
    await expect(text.getByRole("heading", { name: "Plan" })).toBeVisible()
    await expect(text.locator("strong")).toHaveText("draft")
    await expect(text.getByRole("checkbox")).toBeChecked()
    await expect(reader.page.locator(".ProseMirror")).toHaveCount(0)
    await expect(reader.page.locator("[contenteditable='true']")).toHaveCount(0)
    // The outline reads the drawn text.
    await reader.page.setViewportSize({ width: 1440, height: 900 })
    await reader.page.getByRole("tab", { name: "Outline", exact: true }).click()
    await expect(
      reader.page
        .getByRole("navigation", { name: "Outline" })
        .getByRole("button", { name: "Plan" }),
    ).toBeVisible()

    // A writer's comment shows highlighted, and their typing shows as they write, as in the editor.
    await page.goto(`/docs/${doc.id}`)
    const editor = page.locator(".ProseMirror").first()
    await editor.getByText("done", { exact: true }).click()
    await page.keyboard.press("End")
    await page.keyboard.press("ControlOrMeta+Shift+ArrowLeft")
    await page.keyboard.press("ControlOrMeta+Alt+m")
    const draft = page
      .getByRole("tabpanel", { name: "Comments" })
      .getByRole("region", { name: "New comment" })
    await draft.getByRole("textbox", { name: "Comment on the selected text" }).click()
    await page.keyboard.type("Is this done?")
    await page.keyboard.press("Enter")
    await expect(editor.locator("[data-comment-id]")).toHaveText("done")
    await expect(text.locator("[data-comment-id]")).toHaveText("done")
    await expect(text.locator("[data-comment-id]")).toHaveAttribute(
      "data-comment-id",
      (await editor.locator("[data-comment-id]").getAttribute("data-comment-id")) ?? "",
    )

    await editor.getByRole("heading", { name: "Plan" }).click()
    await page.keyboard.press("End")
    await page.keyboard.type(" for spring")
    await expect(text.getByRole("heading", { name: "Plan for spring" })).toBeVisible()
  } finally {
    await reader.context.close()
  }
})

test("Swap panes puts the doc beside in the main pane and the main one beside it", async ({
  page,
}) => {
  const project = await createProject(page)
  const main = await createDoc(page, project.id, unique("Left doc"))
  const side = await createDoc(page, project.id, unique("Right doc"))

  await page.goto(`/p/${project.slug}/docs/${main.id}?split=${side.id}`)
  await expect(page.locator(".ProseMirror")).toHaveCount(2)
  await page.getByRole("button", { name: "Swap panes", exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/docs/${side.id}\\?split=${main.id}`))
  const titles = page.getByRole("textbox", { name: "Doc title" })
  await expect(titles.first()).toHaveValue(side.title)
  await expect(titles.last()).toHaveValue(main.title)
})

test("a doc downloads as Markdown and as HTML, and copies as Markdown, from its menu", async ({
  page,
}) => {
  const project = await createProject(page)
  const doc = await createDoc(page, project.id, unique("Export me"))
  await page.goto(`/p/${project.slug}/docs/${doc.id}`)
  const editor = page.locator(".ProseMirror").first()
  await editor.click()
  await page.keyboard.type("Shipping notes")
  await expect(page.getByRole("status", { name: "All changes saved" })).toBeVisible()

  for (const [entry, extension] of [
    ["Markdown (.md)", "md"],
    ["HTML (.html)", "html"],
  ] as const) {
    const menu = await openDocActions(page, doc.title)
    await menu.getByRole("menuitem", { name: "Export", exact: true }).hover()
    const download = page.waitForEvent("download")
    await page.getByRole("menuitem", { name: entry, exact: true }).click()
    const file = await download
    expect(file.suggestedFilename()).toBe(`${doc.title}.${extension}`)
    const path = await file.path()
    expect(await Bun.file(path).text()).toContain("Shipping notes")
  }

  await page.context().grantPermissions(["clipboard-read", "clipboard-write"])
  const menu = await openDocActions(page, doc.title)
  await menu.getByRole("menuitem", { name: "Copy as Markdown", exact: true }).click()
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toContain("Shipping notes")
})

test("a Markdown file imports as a doc that opens in a tab of its own", async ({ page }) => {
  const project = await createProject(page)
  await page.goto(`/p/${project.slug}/docs`)
  const title = unique("Imported plan")
  await page.getByRole("button", { name: "More doc actions" }).click()
  const chooser = page.waitForEvent("filechooser")
  await page.getByRole("menuitem", { name: "Import Markdown file…" }).click()
  await (
    await chooser
  ).setFiles({
    name: `${title}.md`,
    mimeType: "text/markdown",
    buffer: Buffer.from("---\naliases: [Plan B]\n---\n# Goals\n\nShip the import.\n"),
  })
  await expect(page.getByRole("textbox", { name: "Doc title" })).toHaveValue(title)
  await expect(page.locator("main").getByText("Ship the import.")).toBeVisible()
  await expect(
    page.getByRole("tree", { name: "Docs", exact: true }).getByText(title, { exact: true }),
  ).toBeVisible()
})

test("a comma and Enter in Tags add two tags at once, and spaces become dashes", async ({
  page,
}) => {
  const project = await createProject(page)
  const doc = await createDoc(page, project.id, unique("Tagged"))
  await page.goto(`/p/${project.slug}/docs/${doc.id}`)
  await page.getByRole("button", { name: /^Properties/ }).click()
  const field = page.getByRole("combobox", { name: "Tags", exact: true })
  await field.pressSequentially("Alpha,beta")
  await field.press("Enter")
  await field.pressSequentially("Second Tag Here")
  await field.press("Enter")
  for (const tag of ["alpha", "beta", "second-tag-here"])
    await expect(page.getByRole("button", { name: `Remove ${tag}`, exact: true })).toBeVisible()
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await expect(async () => {
    const saved = await api<{ properties: Record<string, { value: unknown }> }>(
      page.request,
      "GET",
      `/api/docs/${doc.id}`,
    )
    expect(saved.properties["tags"]?.value).toEqual(["alpha", "beta", "second-tag-here"])
  }).toPass({ timeout: 10_000 })
})

test("a manager sets a review interval and an editor marks the doc verified", async ({ page }) => {
  const project = await createProject(page)
  const doc = await createDoc(page, project.id, unique("Runbook"))
  await page.goto(`/p/${project.slug}/docs/${doc.id}`)
  await page.getByRole("button", { name: /^Properties/ }).click()
  await page.getByRole("spinbutton", { name: "Review every (days)" }).fill("30")
  await page.getByRole("button", { name: "Save", exact: true }).click()
  // Never verified yet: it is due at once, and says so above the properties too.
  await expect(page.getByRole("button", { name: /^Properties.*Needs review/ })).toBeVisible()
  await page.getByRole("button", { name: "Mark verified", exact: true }).click()
  await expect(page.getByText(/^Verified /)).toBeVisible()
  await expect(page.getByRole("button", { name: /Needs review/ })).toHaveCount(0)

  const saved = await api<{ reviewEveryDays: number | null; verifiedAt: string | null }>(
    page.request,
    "GET",
    `/api/docs/${doc.id}`,
  )
  expect(saved.reviewEveryDays).toBe(30)
  expect(saved.verifiedAt).not.toBeNull()
})
