/**
 * What the assistant's specs share. `E2E_SHOTS_DIR` saves screenshots there of each state they
 * pass through, light and dark, at 1440, 1024 and 375 px; without it `shoot` does nothing.
 */
import type { Page } from "@playwright/test"
import { mkdirSync } from "node:fs"
import { join } from "node:path"

const SHOTS = process.env.E2E_SHOTS_DIR ?? ""

/** Saves `name` light and dark at desktop, tablet and phone width, then puts the page back. */
export const shoot = async (page: Page, name: string) => {
  if (SHOTS === "") return
  mkdirSync(SHOTS, { recursive: true })
  const size = page.viewportSize() ?? { width: 1280, height: 720 }
  for (const [width, height] of [
    [1440, 900],
    [1024, 768],
    [375, 812],
  ] as const) {
    for (const scheme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height })
      await page.emulateMedia({ colorScheme: scheme })
      await page.waitForTimeout(150)
      await page.screenshot({ path: join(SHOTS, `${name}-${scheme}-${width}.png`) })
    }
  }
  await page.setViewportSize(size)
  await page.emulateMedia({ colorScheme: "light" })
}

/** An answer with one generated block holding every kind the library has. */
export const EVERY_KIND = [
  "Everything a block can show.",
  "",
  "```openui-lang",
  "root = Stack([heading, text, figures, bars, lines, share, tabs, section, callout, badges, progress, list, table, buttons, form, reference])",
  'heading = Heading("Release 4.2")',
  'text = Text("Most work sits in **Review**; two tasks are late.")',
  'figures = Figures([Figure("Open", 14), Figure("Overdue", 2, "since Monday", "negative"), Figure("Done", 31, "this week", "positive")])',
  'bars = BarChart("Open tasks by column", ["To do", "Doing", "Review"], [Series("Tasks", [3, 4, 7])])',
  'lines = LineChart("Done per week", ["W1", "W2", "W3", "W4"], [Series("Done", [5, 8, 6, 12]), Series("Opened", [7, 6, 9, 8])])',
  'share = ShareChart("Open by assignee", ["Ana", "Ben", "Cleo"], [6, 5, 3])',
  'tabs = Tabs([Tab("Late", [List(["Fix the login", "Write the notes"])]), Tab("Next", [Text("The release review.")])])',
  'section = Section("How this was counted", [Text("Tasks of the project, open now.")])',
  'callout = Callout("Two tasks are past their date.", "warning")',
  'badges = Badges([Badge("On track", "positive"), Badge("2 late", "warning")])',
  'progress = Progress("Release checklist", 7, 10)',
  'list = List(["Ship the beta", "Write the notes"])',
  'table = Table(["Task", "Owner", "Due"], [["Fix the login", "Ana", "Mon"], ["Write the notes", "Ben", "Tue"]])',
  'buttons = Buttons([Button("Show the late tasks", @ToAssistant("Which tasks are late?")), Button("Copy the summary", @Copy("14 open, 2 late"))])',
  'form = Form("plan", [TextField("goal", "Goal"), SelectField("size", "Size", ["S", "M", "L"]), Checkbox("urgent", "Urgent")], [Button("Plan it", @ToAssistant("Plan it"))])',
  'reference = Reference("doc", "not-an-id", "Release plan")',
  "```",
].join("\n")
