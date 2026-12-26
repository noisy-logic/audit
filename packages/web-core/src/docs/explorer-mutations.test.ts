import "../../test/dom.ts"
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { MutationObserver, QueryClient } from "@tanstack/query-core"
import type { DocTree } from "@audit/domain/docs/schema"
import type { EntityId } from "@audit/domain/ids"
import { serveApi } from "../../test/api.ts"
import { doc, folder, itemId } from "../../test/doc-tree-fixtures.ts"
import { type Notice, setToaster } from "../toast.ts"
import type { AccessConfirmation } from "./explorer-mutations.ts"
import { docKeys } from "./queries.ts"

// Loaded after dom.ts registers the Lingui macro mock.
const { moveItemsMutation, renameItemMutation } = await import("./explorer-mutations.ts")
const { placeNewDoc } = await import("./new-docs.ts")

const id = (name: string) => itemId<EntityId>(name)

const source: DocTree = {
  folders: [folder("Team", null, "a1"), folder("Private", null, "a3", { restricted: true })],
  docs: [doc("Plan", "Team", "a1")],
}

let notices: Array<Notice> = []
beforeEach(() => {
  notices = []
  setToaster((notice) => notices.push(notice))
})
afterEach(() => setToaster(() => undefined))

const seeded = () => {
  const queryClient = new QueryClient()
  queryClient.setQueryData(docKeys.space, source)
  return queryClient
}

const parentOfPlan = (queryClient: QueryClient) =>
  queryClient.getQueryData<DocTree>(docKeys.space)?.docs.find((node) => node.id === id("Plan"))
    ?.parentId

describe("explorer writes", () => {
  test("a refused rename shows at once, then rolls back and says why", async () => {
    const queryClient = seeded()
    const refused = Response.json(
      { _tag: "Forbidden", action: "doc.rename", message: "no" },
      { status: 403 },
    )
    const sent = Promise.withResolvers<void>()
    const answer = Promise.withResolvers<Response>()
    serveApi(({ url }) => {
      if (!url.pathname.endsWith("/rename")) return undefined
      sent.resolve()
      return answer.promise
    })
    const title = () =>
      queryClient.getQueryData<DocTree>(docKeys.space)?.docs.find((node) => node.id === id("Plan"))
        ?.title
    const observer = new MutationObserver(queryClient, renameItemMutation(queryClient))
    const running = observer.mutate({ kind: "doc", id: id("Plan"), title: "Budget" })
    await sent.promise
    expect(title()).toBe("Budget")
    answer.resolve(refused)
    await running.catch(() => undefined)
    expect(title()).toBe("Plan")
    expect(notices.map((notice) => notice.title)).toEqual(["You don't have permission to do that."])
  })

  test("a move that changes who can see it becomes a confirmation with its retry", async () => {
    const queryClient = seeded()
    const sent: Array<unknown> = []
    serveApi(({ url, body }) => {
      if (url.pathname !== "/api/docs/items/move") return undefined
      sent.push(body)
      if (sent.length === 1) {
        return Response.json(
          {
            _tag: "Conflict",
            message: "This move changes who can see it",
            current: { accessChange: { gain: 0, lose: 3 } },
          },
          { status: 409 },
        )
      }
      const moved = { ...source.docs[0]!, parentId: id("Private"), position: "a5", version: 2 }
      return Response.json([{ type: "doc", doc: moved }])
    })
    const confirmed = Promise.withResolvers<AccessConfirmation>()
    const options = moveItemsMutation(queryClient, confirmed.resolve)
    const request = { ids: [id("Plan")], parentId: id("Private") }
    await new MutationObserver(queryClient, options).mutate(request).catch(() => undefined)
    const confirmation = await confirmed.promise
    expect(confirmation).toMatchObject({
      gain: 0,
      lose: 3,
      items: 1,
      description: "3 people will stop seeing it.",
      retry: { ...request, acceptAccessChange: true },
    })
    expect(parentOfPlan(queryClient)).toBe(id("Team"))
    expect(notices).toEqual([])
    await new MutationObserver(queryClient, options).mutate(confirmation.retry)
    expect(sent[1]).toMatchObject({ acceptAccessChange: true, parentId: id("Private") })
    expect(parentOfPlan(queryClient)).toBe(id("Private"))
  })

  test("a rollback does not overwrite a tree changed since", async () => {
    const queryClient = seeded()
    const sent = Promise.withResolvers<void>()
    const answer = Promise.withResolvers<Response>()
    serveApi(({ url }) => {
      if (!url.pathname.endsWith("/rename")) return undefined
      sent.resolve()
      return answer.promise
    })
    const observer = new MutationObserver(queryClient, renameItemMutation(queryClient))
    const running = observer.mutate({ kind: "folder", id: id("Team"), title: "Crew" })
    await sent.promise
    const fresh = queryClient.setQueryData(docKeys.space, { ...source, docs: [] })
    answer.resolve(Response.json({ _tag: "Conflict", message: "changed" }, { status: 409 }))
    await running.catch(() => undefined)
    expect(queryClient.getQueryData(docKeys.space)).toBe(fresh)
    expect(queryClient.getQueryState(docKeys.space)?.isInvalidated).toBe(true)
  })
})

describe("new notes", () => {
  test("a new note lands in its folder; one in a folder the tree lacks fetches the trees", () => {
    const queryClient = seeded()
    placeNewDoc(queryClient, doc("Today", "Team", "a5"))
    expect(
      queryClient.getQueryData<DocTree>(docKeys.space)?.docs.map((node) => node.title),
    ).toEqual(["Plan", "Today"])
    expect(queryClient.getQueryState(docKeys.space)?.isInvalidated).toBe(false)
    placeNewDoc(queryClient, doc("Daily", "Daily notes", "a1"))
    expect(queryClient.getQueryState(docKeys.space)?.isInvalidated).toBe(true)
  })
})
