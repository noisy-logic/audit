import { type APIRequestContext, expect, test } from "@playwright/test"
import { BASE_URL, OWNER_STATE, api, chooseView, anotherMember, unique } from "./helpers.ts"

test.use({ storageState: OWNER_STATE })

const SPACE_ID = "018f0000-0000-7000-8000-000000000001"

/** Admin → Workspace → Editor; the endpoint answers 204, so not through `api`. */
const setWorkspaceSourceMode = async (request: APIRequestContext, sourceMode: boolean) => {
  const response = await request.patch("/api/admin/editor", {
    data: { sourceMode },
    headers: { origin: BASE_URL },
  })
  expect(response.status()).toBe(204)
}

interface CreatedDoc {
  readonly id: string
  readonly title: string
}

test("source mode edits the doc's Markdown and returns to live preview when the workspace turns it off", async ({
  page,
}) => {
  await setWorkspaceSourceMode(page.request, true)
  try {
    await api(page.request, "PATCH", "/api/me/editor", { sourceMode: true, vimKeys: false })
    const doc = await api<CreatedDoc>(page.request, "POST", "/api/docs/import", {
      parentId: SPACE_ID,
      title: unique("Source mode"),
      markdown: "# Plan\n\nFirst **bold** line.",
    })

    await page.goto(`/docs/${doc.id}`)
    await expect(page.locator(".ProseMirror").first()).toContainText("First bold line.")
    await chooseView(page, "Source")

    const source = page.getByRole("textbox", { name: "Document Markdown", exact: true })
    await expect(source).toContainText("First **bold** line.")
    await source.click()
    await page.keyboard.press("ControlOrMeta+End")
    await page.keyboard.press("Enter")
    await page.keyboard.press("Enter")
    await page.keyboard.type("Added in *source* mode")
    // Saved after the pause: the stored doc (written after the collab store's debounce) has it.
    await expect
      .poll(async () => (await page.request.get(`/api/docs/${doc.id}/export/md`)).text(), {
        timeout: 30_000,
      })
      .toContain("Added in *source* mode")

    // Entering source mode saved a version first.
    const versions = await api<ReadonlyArray<{ readonly label: string | null }>>(
      page.request,
      "GET",
      `/api/docs/${doc.id}/versions`,
    )
    expect(versions.some((version) => version.label === "Before source mode")).toBe(true)

    // Live preview shows the edit, formatted.
    await chooseView(page, "Edit")
    const editor = page.locator(".ProseMirror").first()
    await expect(editor).toContainText("Added in source mode")
    await expect(editor.locator("em", { hasText: "source" })).toBeVisible()

    // Back in source mode, then the admin turns the workspace switch off: the tab returns to
    // live preview and the toggle disappears.
    await chooseView(page, "Source")
    await expect(source).toContainText("Added in *source* mode")
    await setWorkspaceSourceMode(page.request, false)
    await expect(page.getByRole("textbox", { name: "Document Markdown", exact: true })).toHaveCount(
      0,
    )
    await page.getByRole("button", { name: /^Views: / }).click()
    await expect(page.getByRole("menuitemradio", { name: "Source" })).toHaveCount(0)
    await page.keyboard.press("Escape")
    await expect(page.locator(".ProseMirror").first()).toContainText("Added in source mode")
  } finally {
    await setWorkspaceSourceMode(page.request, false)
  }
})

test("edits that cannot be saved yet are kept across leaving source mode and saved on Retry", async ({
  page,
}) => {
  await setWorkspaceSourceMode(page.request, true)
  try {
    await api(page.request, "PATCH", "/api/me/editor", { sourceMode: true, vimKeys: false })
    const doc = await api<CreatedDoc>(page.request, "POST", "/api/docs/import", {
      parentId: SPACE_ID,
      title: unique("Kept edits"),
      markdown: "Kept line.",
    })
    // The version taken before the first source-mode write fails.
    const versions = `**/api/docs/${doc.id}/versions`
    await page.route(versions, (route) =>
      route.request().method() === "POST" ? route.abort() : route.continue(),
    )

    await page.goto(`/docs/${doc.id}`)
    await expect(page.locator(".ProseMirror").first()).toContainText("Kept line.")
    await chooseView(page, "Source")
    const source = page.getByRole("textbox", { name: "Document Markdown", exact: true })
    await expect(source).toContainText("Kept line.")
    await source.click()
    await page.keyboard.press("ControlOrMeta+End")
    await page.keyboard.press("Enter")
    await page.keyboard.press("Enter")
    await page.keyboard.type("Not lost")
    await expect(page.getByRole("button", { name: "Copy the text" })).toBeVisible()

    // Leaving source mode keeps them, and says so.
    await chooseView(page, "Edit")
    await expect(page.getByText(/source-mode changes are (not|still not) saved/)).toBeVisible()
    await expect(page.locator(".ProseMirror").first()).not.toContainText("Not lost")
    // Kept across a reload too.
    await page.reload()
    await expect(page.getByText(/source-mode changes are (not|still not) saved/)).toBeVisible()

    await page.unroute(versions)
    await page.getByRole("button", { name: "Retry" }).click()
    await expect(page.locator(".ProseMirror").first()).toContainText("Not lost")
    await expect(page.getByText(/source-mode changes are (not|still not) saved/)).toHaveCount(0)
  } finally {
    await setWorkspaceSourceMode(page.request, false)
  }
})

test("a table in source mode: edits around it leave it alone, edits to its Markdown land, with someone else editing", async ({
  page,
  browser,
}) => {
  await setWorkspaceSourceMode(page.request, true)
  const member = await anotherMember(page, browser)
  try {
    await api(page.request, "PATCH", "/api/me/editor", { sourceMode: true, vimKeys: false })
    // Cells with ids, as the editor makes them: written as the table's JSON before the GFM table.
    const cell = (type: string, text: string, id: string) => ({
      type,
      content: [{ type: "paragraph", attrs: { id }, content: [{ type: "text", text }] }],
    })
    const table = {
      type: "table",
      attrs: { id: "t1" },
      content: [
        {
          type: "tableRow",
          content: [cell("tableHeader", "a", "h1"), cell("tableHeader", "b", "h2")],
        },
        { type: "tableRow", content: [cell("tableCell", "1", "c1"), cell("tableCell", "2", "c2")] },
      ],
    }
    const doc = await api<CreatedDoc>(page.request, "POST", "/api/docs/import", {
      parentId: SPACE_ID,
      title: unique("Source table"),
      markdown: [
        "Intro line. ^p1",
        "",
        `<!--audit:table:${JSON.stringify(table)}-->`,
        "| a | b |",
        "| --- | --- |",
        "| 1 | 2 |",
        "",
        "^t1",
        "",
        "After table. ^p2",
        "",
      ].join("\n"),
    })
    const exported = async () => (await page.request.get(`/api/docs/${doc.id}/export/md`)).text()
    const tableText = "| a | b |\n| --- | --- |\n| 1 | 2 |\n\n"
    // Before anything is typed: the export to compare against.
    await expect.poll(exported).toBe(`Intro line.\n\n${tableText}After table.\n`)

    await member.page.goto(`/docs/${doc.id}`)
    const theirs = member.page.locator(".ProseMirror").first()
    await expect(theirs).toContainText("After table.")
    await page.goto(`/docs/${doc.id}`)
    await expect(page.locator(".ProseMirror").first()).toContainText("Intro line.")
    await chooseView(page, "Source")
    const source = page.getByRole("textbox", { name: "Document Markdown", exact: true })
    await expect(source).toContainText("| 1 | 2 |")

    // Saved several times over: the table stays as it was.
    await source.click()
    let typed = ""
    for (const letter of ["X", "Y", "Z"]) {
      await page.keyboard.press("ControlOrMeta+Home")
      await page.keyboard.type(letter)
      typed = `${letter}${typed}`
      await expect
        .poll(exported, { timeout: 30_000 })
        .toBe(`${typed}Intro line.\n\n${tableText}After table.\n`)
    }

    // The other person types below the table while a cell is edited in the Markdown.
    await theirs.getByText("After table.").click()
    await member.page.keyboard.press("End")
    await member.page.keyboard.type(" Theirs.")
    await source.getByText("| 1 | 2 |").click()
    await page.keyboard.press("End")
    await page.keyboard.press("ArrowLeft")
    await page.keyboard.press("ArrowLeft")
    await page.keyboard.type("9")
    await expect
      .poll(exported, { timeout: 30_000 })
      .toBe(`ZYXIntro line.\n\n| a | b |\n| --- | --- |\n| 1 | 29 |\n\nAfter table. Theirs.\n`)
    await expect(theirs.locator("table tr")).toHaveCount(2)
    await expect(theirs.locator("table")).toContainText("29")
    await expect(source).toContainText("After table. Theirs.")
  } finally {
    await member.context.close()
    await setWorkspaceSourceMode(page.request, false)
  }
})
