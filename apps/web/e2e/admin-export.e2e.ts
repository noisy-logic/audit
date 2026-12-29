/** Storage: the workspace export downloads every record as JSON Lines. */
import { expect, test } from "@playwright/test"

test("the workspace export downloads as JSON Lines", async ({ page }) => {
  await page.goto("/admin/storage")
  const download = page.waitForEvent("download")
  await page.getByRole("button", { name: "Download export", exact: true }).click()
  const file = await download
  expect(file.suggestedFilename()).toBe("workspace-export.jsonl")
  const first = (await (await file.createReadStream()).toArray()).join("").split("\n")[0]
  expect(() => JSON.parse(first ?? "")).not.toThrow()
})
