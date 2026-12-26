import "../../../test/dom.ts"
import { afterEach, describe, expect, test } from "bun:test"
import { cleanup } from "@testing-library/react"
import { renderWithProviders } from "../../../test/render.tsx"

// Dynamic: the Lingui macro mock in test/dom.ts must be installed before the import graph loads.
const { ReadOnlyNotice } = await import("./collab-editor.tsx")

afterEach(cleanup)

const notice = async (role: "manager" | "editor" | "commenter" | "viewer", canEdit: boolean) =>
  (await renderWithProviders(<ReadOnlyNotice role={role} canEdit={canEdit} />)).container
    .textContent

describe("the read-only notice says why", () => {
  test("a writer in reading mode gets no notice: the status bar says Read", async () => {
    expect(await notice("editor", true)).toBe("")
    cleanup()
    expect(await notice("manager", true)).toBe("")
  })

  test("commenters and viewers keep their own messages", async () => {
    expect(await notice("commenter", false)).toBe(
      "You can comment on this document but not edit it.",
    )
    cleanup()
    expect(await notice("viewer", false)).toBe(
      "You can read this document. Ask an editor to change it.",
    )
  })

  test("an editor on a read-only connection is told to ask an editor", async () => {
    expect(await notice("editor", false)).toBe(
      "You can read this document. Ask an editor to change it.",
    )
  })
})
