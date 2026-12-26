import "../../../test/dom.ts"
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react"
import { useState } from "react"
import { apiRequests, serveApi } from "@audit/web-core/test/api"
import { boardId, boardView, taskId } from "@audit/web-core/test/board-fixtures"
import { renderWithProviders } from "../../../test/render.tsx"
import { UntilGone, dropRow, seedRow } from "../../../test/until-gone.tsx"
// Loaded after dom.ts registers the Lingui macro mock; static imports evaluate too early.
const { BulkBar } = await import("./bulk-bar.tsx")
const { useAnnouncement } = await import("../../lib/announce.ts")

/** What the shell's live region would say now. */
const Spoken = () => <output data-testid="spoken">{useAnnouncement().text}</output>

beforeEach(() => serveApi(() => undefined))
afterEach(cleanup)

describe("selection", () => {
  test("each change of the selection is announced", async () => {
    const Harness = () => {
      const [ids, setIds] = useState(["a"])
      return (
        <>
          <Spoken />
          <button type="button" onClick={() => setIds(["a", "b"])}>
            Select another
          </button>
          <BulkBar
            boardId={boardId}
            taskIds={ids.map(taskId)}
            columns={boardView().columns}
            labels={[]}
            members={[]}
            onDone={() => {}}
          />
        </>
      )
    }
    await renderWithProviders(<Harness />)
    const page = within(document.body)
    const spoken = page.getByTestId("spoken")
    await waitFor(() => expect(spoken.textContent).toBe("1 selected"))
    fireEvent.click(page.getByRole("button", { name: "Select another" }))
    await waitFor(() => expect(spoken.textContent).toBe("2 selected"))
  })
})

describe("bulk delete", () => {
  test("clears the selection even when the bar unmounts before the delete answers", async () => {
    const deletePath = "/api/tasks/bulk/delete"
    const reply = Promise.withResolvers<Response>()
    serveApi(({ url }) => (url.pathname === deletePath ? reply.promise : undefined))
    const onDone = mock(() => {})
    const { queryClient } = await renderWithProviders(
      <UntilGone>
        <BulkBar
          boardId={boardId}
          taskIds={[taskId("a")]}
          columns={boardView().columns}
          labels={[]}
          members={[]}
          onDone={onDone}
        />
      </UntilGone>,
      { seed: seedRow },
    )

    fireEvent.click(within(document.body).getByRole("button", { name: "Delete" }))
    const dialog = await within(document.body).findByRole("dialog")
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }))
    await waitFor(() =>
      expect(apiRequests.some((request) => request.url.pathname === deletePath)).toBe(true),
    )
    // The board refetch removes the deleted cards, and with them the selection showing this bar.
    await dropRow(queryClient)
    await within(document.body).findByText("Gone")
    reply.resolve(new Response(null, { status: 204 }))

    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1))
  })
})
