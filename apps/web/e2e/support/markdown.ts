import { expect, type Locator, type Page } from "@playwright/test"

/** Types Markdown the way a person does: line by line, Enter between lines. */
export const typeMarkdown = async (page: Page, lines: ReadonlyArray<string>) => {
  for (const [index, line] of lines.entries()) {
    if (index > 0) await page.keyboard.press("Enter")
    if (line !== "") await page.keyboard.type(line, { delay: 10 })
  }
}

/** Headings, lists, a task list, code and a link, as typed into `root`. */
export const expectRendered = async (root: Locator, boardPath: string) => {
  await expect(root.locator("h2")).toHaveText("Release notes")
  await expect(root.locator("ul:not([data-type]) > li")).toHaveText(["first", "second"])
  await expect(root.locator('ul[data-type="taskList"] li > div')).toHaveText("follow up")
  await expect(root.locator("strong")).toHaveText("bold")
  await expect(root.locator("pre code")).toHaveText("npm run build")
  const link = root.locator(`a.rich-link[href="${boardPath}"]`)
  await expect(link).toHaveText("the board")
  await expect(link).toBeVisible()
  // Visibly a link: underlined, in the link colour (not the body text colour), with a pointer.
  // Asked again until it holds: the editor may replace the node between the locator and the read.
  await expect
    .poll(() =>
      link.evaluate((element) => {
        const computed = getComputedStyle(element)
        return {
          underline: computed.textDecorationLine.includes("underline"),
          cursor: computed.cursor,
          differsFromText: computed.color !== getComputedStyle(element.parentElement!).color,
        }
      }),
    )
    .toEqual({ underline: true, cursor: "pointer", differsFromText: true })
  return link
}

export const LINES = (boardPath: string) => [
  "## Release notes",
  "- first",
  "second",
  "",
  "[ ] follow up",
  "",
  `Ship it **bold** now, see [the board](${boardPath}) `,
  "```",
  "npm run build",
]
