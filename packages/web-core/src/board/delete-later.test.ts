import "../../test/dom.ts"
import { expect, test } from "bun:test"
import { QueryClient } from "@tanstack/query-core"
import { boardId, boardView, taskId } from "../../test/board-fixtures.ts"
import { setToaster, type Notice } from "../toast.ts"
// Loaded after dom.ts registers the Lingui macro mock.
const { deleteTasksLater, waitingDeletes, withoutTasks } = await import("./delete-later.ts")

test("a card waiting for its delete stays off a view loaded meanwhile; Undo brings back only its own", () => {
  const notices: Array<Notice> = []
  setToaster((notice) => notices.push(notice))
  const queryClient = new QueryClient()
  deleteTasksLater(queryClient, boardId, [taskId("a")], "OPS-1")
  deleteTasksLater(queryClient, boardId, [taskId("b")], "OPS-2")

  // A view the server sent after the deletes (another filter) still holds both cards.
  const shown = (ids: ReadonlySet<string>) =>
    withoutTasks(boardView(), ids)
      .columns.flatMap((column) => column.tasks)
      .map((task) => task.id)
  expect(shown(waitingDeletes.get())).not.toContain(taskId("a"))
  expect(shown(waitingDeletes.get())).not.toContain(taskId("b"))

  notices[0]?.action?.onClick()
  expect(shown(waitingDeletes.get())).toContain(taskId("a"))
  expect(shown(waitingDeletes.get())).not.toContain(taskId("b"))
  notices[1]?.action?.onClick()
  setToaster(() => {})
})
