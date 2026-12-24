import "../../../test/dom.ts"
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test"
import { cleanup } from "@testing-library/react"
import type { TaskId } from "@audit/domain/ids"
import { taskDetailQuery } from "../../lib/queries.ts"
import { renderWithProviders } from "../../../test/render.tsx"
// Loaded after dom.ts registers the Lingui macro mock; static imports evaluate too early.
const { TaskEmbedCard } = await import("./nodes.tsx")

const zone = process.env.TZ
beforeAll(() => {
  // West of UTC, where the UTC midnight a due day is stored as falls on the day before.
  process.env.TZ = "America/Sao_Paulo"
})
afterAll(() => {
  if (zone === undefined) delete process.env.TZ
  else process.env.TZ = zone
})
afterEach(cleanup)

test("a task card shows the task's due day wherever the reader is", async () => {
  const taskId = "task-1" as TaskId
  const dueAt = new Date("2026-12-24T00:00:00Z")
  const view = await renderWithProviders(<TaskEmbedCard taskId={taskId} />, {
    seed: (queryClient) =>
      queryClient.setQueryData(taskDetailQuery(taskId).queryKey, {
        id: taskId,
        key: "WORK-7",
        projectKey: "WORK",
        title: "Ship it",
        dueAt,
      } as never),
  })
  const day = dueAt.toLocaleDateString(undefined, { timeZone: "UTC" })
  expect(view.getByText(`Due ${day}`)).toBeDefined()
  expect(dueAt.toLocaleDateString()).not.toBe(day)
})
