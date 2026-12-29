import { readFile } from "node:fs/promises"
import { expect, test } from "@playwright/test"
import { api, unique } from "./helpers.ts"
import { storedZip, zipEntryNames } from "./support/zip.ts"

interface ProjectDetail {
  readonly id: string
  readonly slug: string
}

/** A 1×1 transparent PNG. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
)

test("a vault zip imports with a report, its links open their docs, and a folder exports as a vault", async ({
  page,
}) => {
  const { slug } = await api<ProjectDetail>(page.request, "POST", "/api/projects", {
    name: unique("Vault project"),
  })
  const vault = unique("Garden")
  const zip = storedZip({
    [`${vault}/A.md`]: "See [[B]] and [[B#Heading]].\n\n![[pic.png]]\n",
    [`${vault}/folder/B.md`]: "# Heading\n\nBody of B.\n",
    [`${vault}/pic.png`]: PNG,
  })

  // Import from the project's docs tree.
  await page.goto(`/p/${slug}/docs`)
  await page.getByRole("button", { name: "More file actions" }).click()
  await page.getByRole("menuitem", { name: "Import vault…" }).click()
  const dialog = page.getByRole("dialog", { name: "Import vault" })
  await dialog
    .locator('input[type="file"]')
    .setInputFiles({ name: `${vault}.zip`, mimeType: "application/zip", buffer: zip })
  await dialog.getByRole("button", { name: "Import", exact: true }).click()

  // The report: both notes, every link resolved, nothing to list.
  await expect(dialog.getByText(`Imported “${vault}”.`)).toBeVisible({ timeout: 30_000 })
  await expect(dialog.getByLabel("Notes: 2")).toBeVisible()
  await expect(dialog.getByLabel("Attachments: 1")).toBeVisible()
  await expect(dialog.getByLabel("Unresolved links: 0")).toBeVisible()

  // Open the imported root (a folder now: docs nest only in folders), then A, then B through A's link.
  await dialog.getByRole("button", { name: "Open imported doc" }).click()
  await expect(dialog).toHaveCount(0)
  const tree = page.getByRole("tree", { name: "Docs" })
  await expect(tree.getByRole("treeitem", { name: vault, exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  await tree.getByRole("link", { name: "A", exact: true }).click()
  const editorA = page.locator(".ProseMirror").first()
  await expect(editorA).toContainText("See")
  await expect(editorA.locator("img")).toHaveCount(1)
  // Live preview shows the caret's paragraph as source: the caret leaves the links' line first.
  await editorA.click()
  await page.keyboard.press("ControlOrMeta+End")
  await editorA.locator("a[data-link-chip]").filter({ hasText: /^B$/ }).first().click()
  await expect(tree.getByRole("treeitem", { name: "B", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  )
  await expect(
    page.locator(".ProseMirror").first().getByRole("heading", { name: "Heading" }),
  ).toBeVisible()

  // Export the folder as an Obsidian vault from its row menu.
  await tree.getByRole("button", { name: "Actions for folder", exact: true }).click()
  await page.getByRole("menuitem", { name: "Export", exact: true }).click()
  const download = page.waitForEvent("download")
  await page.getByRole("menuitem", { name: "Obsidian vault (.zip)" }).click()
  const file = await (await download).path()
  const names = zipEntryNames(await readFile(file))
  expect(names.some((name) => name === "B.md" || name.endsWith("/B.md"))).toBe(true)
})

test("a vault imports into the folder whose menu asked for it", async ({ page }) => {
  const project = await api<ProjectDetail>(page.request, "POST", "/api/projects", {
    name: unique("Vault folder project"),
  })
  const folder = await api<{ id: string; title: string }>(page.request, "POST", "/api/folders", {
    parentId: project.id,
    title: unique("Inbox"),
  })
  const vault = unique("Notes")
  const zip = storedZip({ [`${vault}/One.md`]: "One note.\n" })

  await page.goto(`/p/${project.slug}/docs`)
  const tree = page.getByRole("tree", { name: "Docs" })
  await tree.getByRole("treeitem", { name: folder.title, exact: true }).click({ button: "right" })
  await page.getByRole("menuitem", { name: "Import vault here…" }).click()
  const dialog = page.getByRole("dialog", { name: "Import vault" })
  await dialog
    .locator('input[type="file"]')
    .setInputFiles({ name: `${vault}.zip`, mimeType: "application/zip", buffer: zip })
  await dialog.getByRole("button", { name: "Import", exact: true }).click()
  await expect(dialog.getByText(`Imported “${vault}”.`)).toBeVisible({ timeout: 30_000 })
  await dialog.getByRole("button", { name: "Close", exact: true }).first().click()

  const docs = await api<{
    folders: ReadonlyArray<{ id: string; title: string; parentId: string }>
  }>(page.request, "GET", `/api/projects/${project.id}/docs`)
  expect(docs.folders.find((one) => one.title === vault)?.parentId).toBe(folder.id)
})
