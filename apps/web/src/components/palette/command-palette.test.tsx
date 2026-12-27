import "../../../test/dom.ts"
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { act, cleanup, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { serveApi } from "@audit/web-core/test/api"
import { renderWithProviders } from "../../../test/render.tsx"
import { member, seedShell } from "../shell/fixtures.ts"
// Loaded after dom.ts registers the Lingui macro mock.
const { SidebarProvider } = await import("@audit/ui/sidebar.tsx")
const { CommandPalette } = await import("./command-palette.tsx")
const { openCommandPalette } = await import("@audit/web-core/palette/store")

const HIT = {
  entityId: "0190a3c4-0000-7000-8000-000000000001",
  type: "task",
  title: "Ship the release checklist",
  snippet: "",
  url: "/p/OPS/t/7",
  projectId: null,
  updatedAt: "2026-12-01T10:00:00.000Z",
}

/** Answers quick find after `delay` ms with one hit for any non-empty query. */
const serveSearch = (delay: number) =>
  serveApi((request) => {
    if (request.url.pathname !== "/api/search/quick") return undefined
    const q = request.url.searchParams.get("q") ?? ""
    return Bun.sleep(delay).then(() => Response.json(q === "" ? [] : [HIT]))
  })

const renderPalette = async () => {
  const view = await renderWithProviders(
    <SidebarProvider>
      <CommandPalette me={member} />
    </SidebarProvider>,
    { route: "/", seed: (queryClient) => seedShell(queryClient) },
  )
  act(() => openCommandPalette())
  const dialog = await within(document.body).findByRole("dialog")
  return { ...view, dialog, input: within(dialog).getByRole("combobox") }
}

const selected = (dialog: HTMLElement) =>
  dialog.querySelector('[cmdk-item][data-selected="true"]')?.textContent ?? ""

beforeEach(() => localStorage.clear())
afterEach(cleanup)

describe("command palette highlight", () => {
  test("Enter typed before slow results arrive opens the first result, not a command", async () => {
    serveSearch(150)
    const { input, router } = await renderPalette()
    await userEvent.type(input, "ship{Enter}")
    await waitFor(() => expect(router.state.location.pathname).toBe("/p/OPS/t/7"))
  })

  test("the first result becomes highlighted when results arrive", async () => {
    serveSearch(50)
    const { dialog, input } = await renderPalette()
    await userEvent.type(input, "release")
    await waitFor(() => expect(selected(dialog)).toContain("Ship the release checklist"))
  })

  test("a row the person moved to stays highlighted when results arrive", async () => {
    serveSearch(150)
    const { dialog, input } = await renderPalette()
    await userEvent.type(input, "new")
    await userEvent.keyboard("{ArrowDown}")
    const chosen = selected(dialog)
    expect(chosen).not.toBe("")
    await waitFor(() => expect(within(dialog).getByText("Ship the release checklist")).toBeTruthy())
    expect(selected(dialog)).toBe(chosen)
  })

  test("a command's exact name wins over a search result", async () => {
    serveSearch(10)
    const { dialog, input } = await renderPalette()
    await userEvent.type(input, "new doc")
    await waitFor(() => expect(within(dialog).getByText("Ship the release checklist")).toBeTruthy())
    expect(selected(dialog)).toBe("New doc")
  })
})

describe("command palette filtering", () => {
  test("actions, themes and languages narrow with the query, down to No matches.", async () => {
    serveApi((request) =>
      request.url.pathname === "/api/search/quick" ? Response.json([]) : undefined,
    )
    const { dialog, input } = await renderPalette()
    await userEvent.type(input, "dark")
    await waitFor(() => expect(within(dialog).getByText("Dark theme")).toBeTruthy())
    expect(within(dialog).queryByText("New doc")).toBeNull()
    expect(within(dialog).queryByText("Light theme")).toBeNull()
    await userEvent.clear(input)
    await userEvent.type(input, "zzqx")
    await waitFor(() => expect(within(dialog).getByText("No matches.")).toBeTruthy())
    expect(within(dialog).queryByText("Toggle sidebar")).toBeNull()
  })
})
