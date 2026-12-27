import "../../../test/dom.ts"
import { afterEach, expect, test } from "bun:test"
import { cleanup, fireEvent, waitFor } from "@testing-library/react"
import type { DocNode } from "@audit/domain/docs/schema"
import type { DocId, EntityId, ProjectId } from "@audit/domain/ids"
import { renderWithProviders } from "../../../test/render.tsx"
// Loaded after dom.ts registers the Lingui macro mock; static imports evaluate too early.
const { DocTree } = await import("./doc-tree.tsx")
const { ShortcutsHelp } = await import("../shortcuts-help.tsx")
const { setShortcutsHelpOpen } = await import("@audit/web-core/shortcuts/help-store")

const doc = (id: string, position: string): DocNode => ({
  id: id as DocId,
  parentId: "project-1" as EntityId,
  projectId: "project-1" as ProjectId,
  title: id,
  icon: null,
  position,
  restricted: false,
  reviewEveryDays: null,
  ownerUserId: null,
  verifiedAt: null,
  lastEditedAt: null,
  updatedAt: new Date(0),
  version: 1,
  createdBy: null,
  dailyDate: null,
  personal: false,
  properties: {},
  aliases: [],
})

afterEach(cleanup)

test("clicking a row opens its doc through the router, not a page reload", async () => {
  const view = await renderWithProviders(
    <DocTree
      docs={[doc("A", "a0"), doc("B", "a1")]}
      activeDocId={"A" as DocId}
      hrefFor={(docId) => `/docs/${docId}`}
    />,
    { route: "/docs/A" },
  )
  const row = view.getByRole("link", { name: "B" })
  // A real click: the press, the release, then the click, with no movement in between.
  fireEvent.pointerDown(row, { button: 0, isPrimary: true, pointerType: "mouse" })
  fireEvent.pointerUp(row, { button: 0, isPrimary: true, pointerType: "mouse" })
  // The router handles the click and cancels the browser's own navigation (a full reload).
  const handled = !fireEvent.click(row, { button: 0 })
  expect(handled).toBe(true)
  await waitFor(() => expect(view.router.state.location.pathname).toBe("/docs/B"))
})

test("? on a row opens the shortcut list instead of finding a doc", async () => {
  const view = await renderWithProviders(
    <>
      <DocTree
        docs={[doc("A", "a0"), doc("?B", "a1")]}
        activeDocId={"A" as DocId}
        hrefFor={(docId) => `/docs/${docId}`}
      />
      <ShortcutsHelp />
    </>,
    { route: "/docs/A" },
  )
  const row = view.getByRole("link", { name: "A" })
  row.focus()
  fireEvent.keyDown(row, { key: "?" })
  await waitFor(() =>
    expect(view.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeDefined(),
  )
  setShortcutsHelpOpen(false)
})
