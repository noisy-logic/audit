import "../../../test/dom.ts"
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test"
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react"
import { StarterKit } from "@tiptap/starter-kit"
import { EditorContent, useEditor } from "@tiptap/react"
import type { ReactNode } from "react"
import { Schema } from "effect"
import { DocAnchor, DocPreview, EntityRef } from "@audit/domain/docs/schema"
import type { DocId } from "@audit/domain/ids"
import type { DomainEvent } from "@audit/domain/events"
import { apiRequests, serveApi } from "@audit/web-core/test/api"
import { renderWithProviders } from "../../../test/render.tsx"
// Loaded after dom.ts registers the Lingui macro mock; static imports evaluate too early.
const { WikilinkChip } = await import("./wikilink-chip.tsx")
const { WikilinkScopeContext } = await import("./wikilink-scope.ts")
const { applyMessage } = await import("@audit/web-core/realtime/cache")
const { registerBuiltInRealtime } = await import("@audit/web-core/realtime/builtin")
registerBuiltInRealtime()
const { wikilinkView } = await import("./wikilink-node.tsx")
const { Wikilink } = await import("@audit/editor/extensions")
const wikilinkNode = Wikilink.extend({ addNodeView: () => wikilinkView })

const encodeRefs = Schema.encodeSync(Schema.Record(Schema.String, EntityRef))
const encodeAnchors = Schema.encodeSync(Schema.Array(DocAnchor))
const encodePreview = Schema.encodeSync(DocPreview)

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`
const roadmap = id(1)
const secret = id(2)
const current = id(3) as DocId

/** Roadmap is visible (renamed, with a renamed heading); the secret doc is restricted. */
const serve = () =>
  serveApi(({ url, body }) => {
    if (url.pathname === "/api/entities/resolve") {
      const ids = (body as { ids: Array<string> }).ids
      const refs: Record<string, EntityRef> = {}
      for (const wanted of ids) {
        refs[wanted] =
          wanted === roadmap
            ? {
                id: roadmap as EntityRef["id"],
                type: "doc",
                title: "Roadmap 2027",
                restricted: false,
                deleted: false,
              }
            : { id: wanted as EntityRef["id"], restricted: true, deleted: false }
      }
      return Response.json(encodeRefs(refs))
    }
    if (url.pathname === `/api/docs/${roadmap}/anchors`) {
      return Response.json(
        encodeAnchors([
          { anchorId: "goals1", kind: "heading", text: "Goals, revised", position: 0 },
        ]),
      )
    }
    if (url.pathname === `/api/docs/${roadmap}/preview`) {
      expect(url.searchParams.get("anchor")).toBe("goals1")
      return Response.json(
        encodePreview({
          docId: roadmap as DocId,
          title: "Roadmap 2027",
          content: {
            type: "doc",
            content: [
              {
                type: "heading",
                attrs: { level: 2 },
                content: [{ type: "text", text: "Goals, revised" }],
              },
              { type: "paragraph", content: [{ type: "text", text: "Ship the beta in May" }] },
            ],
          },
        }),
      )
    }
    if (url.pathname === `/api/docs/${current}/links/resolve`) {
      return Response.json({ docId: id(9), title: "Plan X", created: true })
    }
    return undefined
  })

const link = (attrs: Partial<Parameters<typeof WikilinkChip>[0]["attrs"]>) => ({
  targetType: "doc",
  targetId: null,
  anchor: null,
  alias: null,
  title: "",
  ...attrs,
})

const inDoc = (node: ReactNode, canResolve = true) => (
  <WikilinkScopeContext value={{ docId: current, canResolve }}>
    <div className="rich-text">
      <h2 data-id="goals1">Goals</h2>
      <p>{node}</p>
    </div>
  </WikilinkScopeContext>
)

beforeEach(serve)
afterEach(cleanup)

describe("WikilinkChip", () => {
  test("shows the target's live title and heading, never the stored title, and navigates with the anchor", async () => {
    const view = await renderWithProviders(
      <WikilinkChip
        attrs={link({ targetId: roadmap, title: "Roadmap (old name)", anchor: "goals1" })}
      />,
    )
    const chip = await view.findByRole("link", { name: "Roadmap 2027 › Goals, revised" })
    expect(chip.getAttribute("href")).toBe(`/docs/${roadmap}?anchor=goals1`)
    expect(view.container.textContent).not.toContain("old name")
    fireEvent.click(chip)
    await waitFor(() => expect(view.router.state.location.pathname).toBe(`/docs/${roadmap}`))
    expect(view.router.state.location.search).toEqual({ anchor: "goals1" })
  })

  test("hovering a doc link previews the linked section", async () => {
    const view = await renderWithProviders(
      <WikilinkChip attrs={link({ targetId: roadmap, title: "Roadmap", anchor: "goals1" })} />,
    )
    const chip = await view.findByRole("link", { name: "Roadmap 2027 › Goals, revised" })
    fireEvent.focus(chip)
    expect(await within(document.body).findByText("Ship the beta in May")).toBeTruthy()
  })

  test("right-click offers Copy link, which copies the link to the heading", async () => {
    const copied: Array<string> = []
    const spy = spyOn(navigator.clipboard, "writeText").mockImplementation(async (text) => {
      copied.push(text)
    })
    const view = await renderWithProviders(
      <WikilinkChip attrs={link({ targetId: roadmap, title: "Roadmap", anchor: "goals1" })} />,
    )
    const chip = await view.findByRole("link", { name: "Roadmap 2027 › Goals, revised" })
    fireEvent.contextMenu(chip)
    const menu = await within(document.body).findByRole("menu")
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Copy link" }))
    await waitFor(() =>
      expect(copied).toEqual([new URL(`/docs/${roadmap}?anchor=goals1`, location.origin).href]),
    )
    spy.mockRestore()
  })

  test("an alias replaces the title", async () => {
    const view = await renderWithProviders(
      <WikilinkChip attrs={link({ targetId: roadmap, title: "Roadmap", alias: "the plan" })} />,
    )
    expect(await view.findByRole("link", { name: "the plan" })).toBeTruthy()
  })

  test("a target the viewer may not see reads Restricted item, without its stored title or anchors", async () => {
    const view = await renderWithProviders(
      <WikilinkChip
        attrs={link({ targetId: secret, title: "Acquisition plan", anchor: "terms1" })}
      />,
    )
    expect(await view.findByText("Restricted item")).toBeTruthy()
    expect(view.container.textContent).not.toContain("Acquisition")
    expect(view.queryByRole("link")).toBeNull()
    expect(apiRequests.some((request) => /\/(anchors|preview)$/.test(request.url.pathname))).toBe(
      false,
    )
  })

  test("a link to a heading of the same doc scrolls to it in place", async () => {
    const scrolled: Array<string | null> = []
    const spy = spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(function (
      this: HTMLElement,
    ) {
      scrolled.push(this.getAttribute("data-id"))
    })
    const view = await renderWithProviders(
      inDoc(
        <>
          <WikilinkChip attrs={link({ anchor: "goals1" })} />
          <WikilinkChip attrs={link({ targetId: current, title: "This doc", anchor: "goals1" })} />
        </>,
      ),
      { route: "/start" },
    )
    serveApi(({ url }) =>
      url.pathname === "/api/entities/resolve"
        ? Response.json(
            encodeRefs({
              [current]: {
                id: current as EntityRef["id"],
                type: "doc",
                title: "This doc",
                restricted: false,
                deleted: false,
              },
            }),
          )
        : undefined,
    )
    await waitFor(() => expect(view.getAllByRole("link")).toHaveLength(2))
    for (const chip of view.getAllByRole("link")) fireEvent.click(chip)
    await waitFor(() => expect(scrolled).toEqual(["goals1", "goals1"]))
    expect(view.router.state.location.pathname).toBe("/start")
    spy.mockRestore()
  })

  test("an unresolved link is dimmed and, in a doc the viewer may edit, creates its doc on click", async () => {
    const view = await renderWithProviders(
      inDoc(<WikilinkChip attrs={link({ title: "Plan X" })} />),
    )
    const chip = await view.findByRole("button", { name: "Plan X" })
    expect(chip.hasAttribute("data-unresolved")).toBe(true)
    fireEvent.click(chip)
    const create = await within(document.body).findByRole("button", { name: "Create “Plan X”" })
    fireEvent.click(create)
    await waitFor(() =>
      expect(
        apiRequests.find((request) => request.url.pathname.endsWith("/links/resolve"))?.body,
      ).toEqual({ title: "Plan X" }),
    )
  })

  test("a reader gets no create offer", async () => {
    const view = await renderWithProviders(
      inDoc(<WikilinkChip attrs={link({ title: "Plan X" })} />, false),
    )
    expect(await view.findByText("Plan X")).toBeTruthy()
    expect(view.queryByRole("button")).toBeNull()
  })
})

function LinkEditor() {
  const editor = useEditor({
    extensions: [StarterKit, wikilinkNode],
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "wikilink",
              attrs: { targetType: "doc", targetId: roadmap, title: "Roadmap (old name)" },
            },
          ],
        },
      ],
    },
  })
  return <EditorContent editor={editor} />
}

describe("wikilink node view", () => {
  test("the editor renders a wikilink with its live title", async () => {
    const view = await renderWithProviders(<LinkEditor />)
    await act(() => Promise.resolve())
    expect(await view.findByRole("link", { name: "Roadmap 2027" })).toBeTruthy()
    expect(view.container.textContent).not.toContain("old name")
  })

  test("a task or channel renamed, or an event deleted, updates the chips of an open note", async () => {
    const task = id(21)
    const channel = id(22)
    const event = id(23)
    const refs: Record<string, EntityRef> = {
      [task]: {
        id: task as EntityRef["id"],
        type: "task",
        title: "Old task",
        key: "OPS-1",
        projectKey: "OPS",
        number: 1,
        restricted: false,
        deleted: false,
      },
      [channel]: {
        id: channel as EntityRef["id"],
        type: "channel",
        title: "old-room",
        restricted: false,
        deleted: false,
      },
      [event]: {
        id: event as EntityRef["id"],
        type: "event",
        title: "Launch call",
        restricted: false,
        deleted: false,
      },
    }
    serveApi(({ url, body }) =>
      url.pathname === "/api/entities/resolve"
        ? Response.json(
            encodeRefs(
              Object.fromEntries(
                (body as { ids: string[] }).ids.map((wanted) => [wanted, refs[wanted]!]),
              ),
            ),
          )
        : undefined,
    )
    const view = await renderWithProviders(
      inDoc(
        <>
          <WikilinkChip attrs={link({ targetType: "task", targetId: task, title: "Old task" })} />
          <WikilinkChip
            attrs={link({ targetType: "channel", targetId: channel, title: "old-room" })}
          />
          <WikilinkChip
            attrs={link({ targetType: "event", targetId: event, title: "Launch call" })}
          />
        </>,
      ),
    )
    expect(await view.findByRole("link", { name: "Old task" })).toBeTruthy()
    expect(await view.findByRole("link", { name: "old-room" })).toBeTruthy()
    expect(await view.findByRole("link", { name: "Launch call" })).toBeTruthy()

    refs[task] = { ...refs[task]!, title: "New task" }
    refs[channel] = { ...refs[channel]!, title: "new-room" }
    refs[event] = { ...refs[event]!, deleted: true }
    const base = { projectId: null, actorId: null, version: 2 }
    const deliver = (event: DomainEvent) =>
      applyMessage(view.queryClient, { _tag: "Event", seq: 1, event })
    deliver({
      ...base,
      _tag: "TaskChanged",
      kind: "updated",
      entityId: task as never,
      boardId: null,
      key: "OPS-1",
    })
    deliver({
      ...base,
      _tag: "ChannelChanged",
      kind: "updated",
      entityId: channel as never,
      channelId: channel as never,
    })
    deliver({
      ...base,
      _tag: "EventChanged",
      kind: "deleted",
      entityId: event as never,
      calendarId: id(24) as never,
      eventId: event as never,
    })

    expect(await view.findByRole("link", { name: "New task" })).toBeTruthy()
    expect(await view.findByRole("link", { name: "new-room" })).toBeTruthy()
    expect(await view.findByText("Deleted item")).toBeTruthy()
  })
})
