import { expect, test } from "@playwright/test"
import { api, mentionDoc, unique } from "./helpers.ts"

interface ProjectDetail {
  readonly id: string
  readonly slug: string
}
interface Board {
  readonly id: string
}
interface CreatedTask {
  readonly id: string
  readonly number: number
  readonly ref: string
  readonly title: string
  readonly version: number
}
interface Channel {
  readonly id: string
}

test("a task mention in a chat message is a chip that opens the task", async ({ page }) => {
  const project = await api<ProjectDetail>(page.request, "POST", "/api/projects", {
    name: unique("Mention project"),
  })
  const [board] = await api<ReadonlyArray<Board>>(
    page.request,
    "GET",
    `/api/projects/${project.id}/boards`,
  )
  if (board === undefined) throw new Error("project has no board")
  const taskTitle = unique("Mentioned task")
  const task = await api<CreatedTask>(page.request, "POST", `/api/boards/${board.id}/tasks`, {
    title: taskTitle,
  })
  const channel = await api<Channel>(page.request, "POST", "/api/chat/channels", {
    name: unique("mention room").toLowerCase().replaceAll(" ", "-"),
    kind: "public",
  })
  await api(page.request, "POST", `/api/chat/channels/${channel.id}/messages`, {
    body: mentionDoc({ id: task.id, type: "task", label: taskTitle }),
  })

  const href = `/p/${project.slug}/t/${task.number}`
  await page.goto(`/c/${channel.id}`)
  const chip = page.locator(`a[href="${href}"]`).first()
  await expect(chip).toBeVisible()
  await chip.click()

  await expect(page).toHaveURL(new RegExp(`${href}$`))
})
