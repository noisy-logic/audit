import "../../../test/dom.ts"
import { afterEach, describe, expect, mock, test } from "bun:test"
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react"
import type { EntityId, NotificationId } from "@audit/domain/ids"
import type { Notification } from "@audit/domain/notifications/schema"
import { renderWithProviders } from "../../../test/render.tsx"
// Loaded after dom.ts registers the Lingui macro mock; static imports evaluate too early.
const { useNotificationActions } = await import("./notification-actions.ts")

const notification: Notification = {
  id: "n1" as NotificationId,
  kind: "mention",
  entityId: "t1" as EntityId,
  actorId: null,
  payload: { taskKey: "OPS-42", commentId: "c9" },
  groupKey: "g",
  readAt: null,
  archivedAt: null,
  createdAt: new Date("2026-06-10T12:00:00Z"),
}

const CopyLink = ({ item }: { readonly item: Notification }) => {
  const action = useNotificationActions({ kind: "notification", notification: item })
    .flat()
    .find((candidate) => candidate.id === "copy-link")
  return action === undefined ? (
    <p>No copy</p>
  ) : (
    <button type="button" onClick={() => action.run?.()}>
      {action.label}
    </button>
  )
}

afterEach(cleanup)

describe("notification menu", () => {
  test("Copy link copies where the row opens, down to the comment", async () => {
    const writeText = mock((_text: string) => Promise.resolve())
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true })
    await renderWithProviders(<CopyLink item={notification} />)

    fireEvent.click(within(document.body).getByRole("button", { name: "Copy link" }))

    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/p/OPS/t/42?comment=c9`),
    )
  })

  test("a notification with nowhere to open offers no link", async () => {
    await renderWithProviders(
      <CopyLink item={{ ...notification, kind: "ai_proposal", payload: {} }} />,
    )
    expect(within(document.body).getByText("No copy")).toBeDefined()
  })
})
