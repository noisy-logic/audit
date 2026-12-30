/**
 * The docs tests that wait on the editor (feat/solid-editor): the `[[` picker in a project doc
 * and the find field as a searchbox. Split from docs.e2e.ts so the workspace part runs.
 */
import { expect, test, type Page } from "@playwright/test"
import { OWNER_STATE, api, unique } from "./helpers.ts"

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

test("typing [[ links another doc, and the chip opens it", async ({ page }) => {
  const project = await createProject(page)
  const target = await createDoc(page, project.id, unique("Linked target"))
  const source = await createDoc(page, project.id, unique("Linking source"))

  await page.goto(`/p/${project.slug}/docs/${source.id}`)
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
  await expect(page).toHaveURL(new RegExp(`/p/${project.slug}/docs/${target.id}$`))
})

test("opening a note from the tree or a tab focuses it, and docs shortcuts work from the page", async ({
  page,
}) => {
  const project = await createProject(page)
  const first = await createDoc(page, project.id, unique("Focus one"))
  const second = await createDoc(page, project.id, unique("Focus two"))

  await page.goto(`/p/${project.slug}/docs/${first.id}`)
  const tree = page.getByRole("tree", { name: "Docs", exact: true })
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
  await expect(page.locator(".ProseMirror:focus")).toHaveCount(1)
  const tabs = page.getByRole("navigation", { name: "Open docs" })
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

test("Alt+F10 moves to the formatting toolbar once; Escape and Tab give the text its focus back", async ({
  page,
}) => {
  const project = await createProject(page)
  const doc = await createDoc(page, project.id, unique("Toolbar keys"))
  await page.goto(`/p/${project.slug}/docs/${doc.id}`)
  const editor = page.locator(".ProseMirror").first()
  await expect(editor).toHaveAttribute("contenteditable", "true")
  await editor.click()
  await page.keyboard.type("Format these words")
  await page.keyboard.press("Shift+Home")

  const toolbar = page.getByRole("toolbar", { name: "Formatting", exact: true })
  const bold = toolbar.getByRole("button", { name: "Bold" })
  await page.keyboard.press("Alt+F10")
  await expect(bold).toBeFocused()
  await page.keyboard.press("ArrowRight")
  await expect(toolbar.getByRole("button", { name: "Italic" })).toBeFocused()

  // Back in the text, a change of the selection leaves the focus there.
  await page.keyboard.press("Escape")
  await expect(editor).toBeFocused()
  await page.keyboard.press("Shift+ArrowLeft")
  await expect(toolbar).toBeVisible()
  await expect(editor).toBeFocused()

  await page.keyboard.press("Alt+F10")
  await expect(bold).toBeFocused()
  await page.keyboard.press("Tab")
  await expect(editor).toBeFocused()
  await page.keyboard.press("Shift+ArrowLeft")
  await expect(editor).toBeFocused()
  await page.keyboard.press("End")
  await page.keyboard.type("!")
  await expect(editor).toContainText("Format these words!")
})

test.describe("without the service worker, which would answer from what it stored", () => {
  test.use({ serviceWorkers: "block" })

  test("a place read in the saved text stays when the editor takes over, and a press there puts the caret there", async ({
    page,
  }) => {
    const project = await createProject(page)
    const doc = await createDoc(page, project.id, unique("Long note"))
    const path = `/p/${project.slug}/docs/${doc.id}`
    await page.goto(path)
    const editor = page.locator(".ProseMirror").first()
    await editor.click()
    for (let line = 1; line <= 90; line++) {
      await page.keyboard.type(`Line ${line} of it`)
      await page.keyboard.press("Enter")
    }
    await page.keyboard.type("The end of it")
    await expect
      .poll(
        async () => JSON.stringify(await api(page.request, "GET", `/api/docs/${doc.id}/text`)),
        {
          timeout: 20_000,
        },
      )
      .toContain("The end of it")

    // The editor's code held back: the saved text is read, and scrolled, first.
    const arrive = Promise.withResolvers<void>()
    await page.route("**/assets/collab-*.js", async (route) => {
      await arrive.promise
      await route.continue()
    })
    await page.reload()
    const saved = page.locator("[data-doc-saved]").getByText("Line 60 of it", { exact: true })
    await expect(saved).toHaveCount(1)
    await saved.evaluate((element) => element.scrollIntoView({ block: "center" }))
    await page.waitForTimeout(500)
    const before = (await saved.boundingBox())!
    await saved.click({ position: { x: 5, y: before.height / 2 } })
    arrive.resolve()
    const line = editor.getByText("Line 60 of it", { exact: true })
    await expect(line).toBeInViewport()
    await expect(editor).toBeFocused()
    await page.waitForTimeout(500)
    expect(Math.abs((await line.boundingBox())!.y - before.y)).toBeLessThanOrEqual(2)
    await page.keyboard.press("Home")
    await page.keyboard.type("Here: ")
    await expect(editor.getByText("Here: Line 60 of it", { exact: true })).toBeInViewport()
  })
})

test("lines typed fast in a new doc keep every letter in its place", async ({ page }) => {
  const project = await createProject(page)
  const lines = ["alpha one", "bravo two", "charlie three", "delta four", "- echo five", "foxtrot"]
  // Whether a letter went astray depended on the frame it came in: several docs, two speeds.
  for (const delay of [0, 0, 0, 20, 20]) {
    const doc = await createDoc(page, project.id, unique("Typed fast"))
    await page.goto(`/p/${project.slug}/docs/${doc.id}`)
    const editor = page.locator(".ProseMirror").first()
    await editor.click()
    for (const [index, line] of lines.entries()) {
      if (index > 0) await page.keyboard.press("Enter")
      await page.keyboard.type(line, { delay })
    }
    // The list is followed by the empty line a doc always ends with.
    await expect(editor.locator(":scope > p")).toHaveText([...lines.slice(0, 4), ""])
    await expect(editor.locator(":scope > ul > li")).toHaveText(["echo five", "foxtrot"])
  }
})

test("a comment on a selection and a reply are sent without a complaint, and keep the focus", async ({
  page,
}) => {
  const project = await createProject(page)
  const doc = await createDoc(page, project.id, unique("Commented"))
  await page.goto(`/p/${project.slug}/docs/${doc.id}`)
  const editor = page.locator(".ProseMirror").first()
  await editor.click()
  await page.keyboard.type("A line to talk about")
  await page.keyboard.press("Shift+Home")
  // Typed on at once: the field is not there yet, and the selected line must stay as it is.
  await page.keyboard.press("ControlOrMeta+Alt+m")
  await page.keyboard.type("Is it true?")
  await expect(page.getByRole("textbox", { name: "Comment on the selected text" })).toHaveText(
    "Is it true?",
  )
  await expect(editor).toHaveText("A line to talk about")
  await page.keyboard.press("ControlOrMeta+Enter")
  const thread = page.locator("li[data-comment-id]")
  await expect(thread).toContainText("Is it true?")
  await expect(thread).toBeFocused()
  await thread.getByRole("button", { name: "Reply", exact: true }).click()
  await page.keyboard.type("It is.")
  await page.keyboard.press("ControlOrMeta+Enter")
  await expect(thread).toContainText("It is.")
  await expect(thread).toBeFocused()
  await expect(page.getByText("Your message was not sent.")).toHaveCount(0)
})

test("the selection bar's Link asks for the address, by pointer and by keyboard", async ({
  page,
}) => {
  const project = await createProject(page)
  const doc = await createDoc(page, project.id, unique("Linked words"))
  await page.goto(`/p/${project.slug}/docs/${doc.id}`)
  const editor = page.locator(".ProseMirror").first()
  await expect(editor).toHaveAttribute("contenteditable", "true")
  await editor.click()
  await page.keyboard.type("first second")
  await page.keyboard.press("Shift+Home")

  const toolbar = page.getByRole("toolbar", { name: "Formatting", exact: true })
  const address = toolbar.getByRole("textbox", { name: "Link address" })
  await toolbar.getByRole("button", { name: "Link", exact: true }).click()
  await expect(address).toBeFocused()
  await address.fill("https://example.com/one")
  await address.press("Enter")
  await expect(editor.locator('a[href="https://example.com/one"]')).toHaveText("first second")
  await expect(editor).toBeFocused()

  await page.keyboard.press("End")
  await page.keyboard.type(" third")
  for (let step = 0; step < 5; step++) await page.keyboard.press("Shift+ArrowLeft")
  await page.keyboard.press("Alt+F10")
  // Bold, Italic, Strikethrough, Inline code, Highlight, then Link.
  for (let step = 0; step < 5; step++) await page.keyboard.press("ArrowRight")
  await expect(toolbar.getByRole("button", { name: "Link", exact: true })).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(address).toBeFocused()
  await page.keyboard.type("https://example.com/two")
  await page.keyboard.press("Enter")
  await expect(editor.locator('a[href="https://example.com/two"]')).toHaveText("third")
  await expect(editor).toBeFocused()
})

test("[[ lists docs whose title holds the text, before tasks whose titles start with it", async ({
  page,
}) => {
  const project = await createProject(page)
  const word = `flow${Date.now().toString(36)}`
  const [board] = await api<ReadonlyArray<{ readonly id: string }>>(
    page.request,
    "GET",
    `/api/projects/${project.id}/boards`,
  )
  if (board === undefined) throw new Error("project has no board")
  // More tasks starting with the word than quick find answers.
  for (let index = 0; index < 21; index++)
    await api(page.request, "POST", `/api/boards/${board.id}/tasks`, { title: `${word} ${index}` })
  const target = await createDoc(page, project.id, `Spec: the ${word} rules`)
  const source = await createDoc(page, project.id, unique("Linking source"))

  await page.goto(`/p/${project.slug}/docs/${source.id}`)
  const editor = page.locator(".ProseMirror").first()
  await expect(editor).toHaveAttribute("contenteditable", "true")
  await editor.click()
  await page.keyboard.type(`[[${word}`)
  const menu = page.getByRole("listbox", { name: "Link", exact: true })
  await expect(menu.getByRole("option").first()).toContainText(target.title)
})
