import { expect, test, type Page } from "@playwright/test"
import { anotherMember, api, paragraph, unique } from "./helpers.ts"

// Replies under a comment, and Resolve and Reopen, which only a comment's author may use (the
// server refuses everyone else, so nobody else is offered them).

interface Board {
  readonly id: string
}
interface CreatedTask {
  readonly id: string
  readonly number: number
}

/** A task in a project every member may comment in, with one comment by its owner. */
const setUp = async (page: Page) => {
  const project = await api<{ id: string; slug: string }>(page.request, "POST", "/api/projects", {
    name: unique("Comments project"),
    memberRole: "commenter",
  })
  const [board] = await api<ReadonlyArray<Board>>(
    page.request,
    "GET",
    `/api/projects/${project.id}/boards`,
  )
  if (board === undefined) throw new Error("project has no board")
  const task = await api<CreatedTask>(page.request, "POST", `/api/boards/${board.id}/tasks`, {
    title: unique("Task with comments"),
  })
  const question = unique("Can someone check the totals")
  await api(page.request, "POST", `/api/tasks/${task.id}/comments`, { body: paragraph(question) })
  return { task, question, path: `/p/${project.slug}/t/${task.number}` }
}

const comment = (page: Page, text: string) =>
  page.getByRole("article", { name: /^Comment by / }).filter({ hasText: text })

test("a commenter replies to a comment; the reply sits under it and focus returns to Reply", async ({
  page,
  browser,
}) => {
  const { question, path } = await setUp(page)
  const someone = await anotherMember(page, browser)
  try {
    const reader = someone.page
    await reader.goto(path)
    const theirs = comment(reader, question)
    // Someone else's comment: Reply, never Resolve, Edit or Delete.
    const reply = theirs.getByRole("button", { name: "Reply", exact: true })
    await expect(reply).toBeVisible()
    await expect(theirs.getByRole("button")).toHaveCount(1)

    await reply.click()
    const editor = reader.getByRole("textbox", { name: "Reply to Olivia Owner" })
    await expect(editor).toBeFocused()
    const answer = unique("I will look tomorrow")
    await reader.keyboard.type(answer, { delay: 5 })
    await reader.getByRole("button", { name: "Post reply" }).click()
    await expect(editor).toHaveCount(0)
    await expect(reply).toBeFocused()
    const replies = reader.getByRole("list", { name: "Replies to Olivia Owner" })
    await expect(
      replies.getByRole("article", { name: `Comment by ${someone.name}` }),
    ).toContainText(answer)
    // A reply is answered in its thread: it offers no Reply and, by its author, no Resolve.
    const mine = replies.getByRole("article").filter({ hasText: answer })
    await expect(mine.getByRole("button", { name: "Reply" })).toHaveCount(0)
    await expect(mine.getByRole("button", { name: "Resolve" })).toHaveCount(0)
    await expect(mine.getByRole("button", { name: "Edit", exact: true })).toBeVisible()

    // The owner reads the reply under the comment.
    await page.goto(path)
    await expect(page.getByRole("list", { name: "Replies to Olivia Owner" })).toContainText(answer)
  } finally {
    await someone.context.close()
  }
})

test("only a comment's author resolves and reopens it; a resolved comment takes no replies", async ({
  page,
  browser,
}) => {
  const { question, path } = await setUp(page)
  const someone = await anotherMember(page, browser)
  try {
    const reader = someone.page
    const note = unique("My own note")
    const mine = comment(reader, note)

    // The member resolves their own comment and reopens it.
    await reader.goto(path)
    await expect(comment(reader, question).getByRole("button", { name: "Resolve" })).toHaveCount(0)
    await reader.getByRole("button", { name: "Write a comment…" }).click()
    await expect(reader.getByRole("textbox", { name: "New comment" })).toBeFocused()
    await reader.keyboard.type(note, { delay: 5 })
    await reader.getByRole("button", { name: "Post comment" }).click()
    await mine.getByRole("button", { name: "Resolve", exact: true }).click()
    await expect(mine.getByText("Resolved", { exact: true })).toBeVisible()
    await expect(mine.getByRole("button", { name: "Reply" })).toHaveCount(0)
    await mine.getByRole("button", { name: "Reopen", exact: true }).click()
    await expect(mine.getByText("Resolved", { exact: true })).toHaveCount(0)
    await expect(mine.getByRole("button", { name: "Resolve", exact: true })).toBeVisible()
    await expect(mine.getByRole("button", { name: "Reply" })).toBeVisible()

    // The owner, a manager, may delete the member's comment but not resolve it.
    await page.goto(path)
    const theirs = comment(page, note)
    await expect(theirs.getByRole("button", { name: "Delete" })).toBeVisible()
    await expect(theirs.getByRole("button", { name: /^(Resolve|Reopen|Edit)$/ })).toHaveCount(0)

    // The owner resolves their own comment; the member then may neither reply nor reopen it.
    const own = comment(page, question)
    await own.getByRole("button", { name: "Resolve", exact: true }).click()
    await expect(own.getByText("Resolved", { exact: true })).toBeVisible()
    await expect(own.getByRole("button", { name: "Reopen", exact: true })).toBeFocused()
    await reader.reload()
    const resolved = comment(reader, question)
    await expect(resolved.getByText("Resolved", { exact: true })).toBeVisible()
    await expect(resolved.getByRole("button")).toHaveCount(0)

    await own.getByRole("button", { name: "Reopen", exact: true }).click()
    await expect(own.getByText("Resolved", { exact: true })).toHaveCount(0)
  } finally {
    await someone.context.close()
  }
})

test("after a comment is posted and a description cleared, no draft is offered to continue", async ({
  page,
}) => {
  const { task, path } = await setUp(page)
  const keptDraft = (field: string) =>
    page.evaluate(
      (suffix) => Object.keys(localStorage).some((key) => key.endsWith(suffix)),
      `task:${task.id}:${field}`,
    )
  await page.goto(path)

  await page.getByRole("button", { name: "Write a comment…" }).click()
  await page.keyboard.type(unique("Totals checked"), { delay: 5 })
  // Typing paused: the draft is kept, as it would be for a reload.
  await expect.poll(() => keptDraft("comment")).toBe(true)
  await page.keyboard.press("Control+Enter")
  const write = page.getByRole("button", { name: "Write a comment…" })
  await expect(write).toBeFocused()
  expect(await keptDraft("comment")).toBe(false)

  await page.getByRole("button", { name: "Add a description…" }).click()
  await page.keyboard.type(unique("Check the totals"), { delay: 5 })
  await expect.poll(() => keptDraft("description")).toBe(true)
  await page.keyboard.press("Control+Enter")
  await page.getByRole("button", { name: "Edit description" }).click()
  await page.keyboard.press("ControlOrMeta+a")
  await page.keyboard.press("Backspace")
  await expect.poll(() => keptDraft("description")).toBe(true)
  await page.keyboard.press("Control+Enter")
  await expect(page.getByRole("button", { name: "Add a description…" })).toBeFocused()
  expect(await keptDraft("description")).toBe(false)
})
