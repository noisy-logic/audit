import "../../../test/dom.ts"
import { afterEach, beforeAll, expect, test } from "bun:test"
import { cleanup } from "@testing-library/react"
import type { DocComment } from "@audit/domain/docs/schema"
import { i18n } from "@audit/web-core/i18n"
import { keys } from "@audit/web-core/queries"
import { renderWithProviders } from "../../../test/render.tsx"
// Loaded after dom.ts registers the Lingui macro mock; static imports evaluate too early.
const { CommentsPanel } = await import("./comments-panel.tsx")

beforeAll(() => i18n.loadAndActivate({ locale: "en", messages: {} }))
afterEach(cleanup)

const comment = {
  id: "00000000-0000-4000-8000-0000000000f1",
  docId: "00000000-0000-4000-8000-0000000000d1",
  authorId: "00000000-0000-4000-8000-0000000000a1",
  body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hi" }] }] },
  bodyText: "Hi",
  anchor: null,
  parentCommentId: null,
  resolvedAt: null,
  editedAt: null,
  createdAt: new Date("2026-12-28T15:00:00Z"),
  version: 1,
} as unknown as DocComment

test("a doc comment shows who wrote it and when, in the profile's time zone", async () => {
  const view = await renderWithProviders(
    <CommentsPanel
      docId={comment.docId}
      comments={[comment]}
      loading={false}
      canComment
      canManage={false}
      currentUserId="someone-else"
      pending={null}
      onPendingDone={() => {}}
    />,
    {
      seed: (queryClient) => {
        queryClient.setQueryData(keys.session, { timezone: "Asia/Tokyo" } as never)
        queryClient.setQueryDefaults(keys.members, { staleTime: Number.POSITIVE_INFINITY })
        queryClient.setQueryData(keys.members, [
          { userId: comment.authorId, displayName: "Ana Souza" },
        ] as never)
      },
    },
  )
  expect(view.getByText("Ana Souza")).toBeTruthy()
  expect(view.getByText("Dec 29, 2026, 12:00 AM")).toBeTruthy()
})
