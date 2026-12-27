import "../../test/dom.ts"
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { QueryClient } from "@tanstack/query-core"
import type { DocDetail, DocNode } from "@audit/domain/docs/schema"
import type { Me } from "@audit/domain/identity/schema"
import type { DocId, EntityId, UserId } from "@audit/domain/ids"
import type { ProjectSummary } from "@audit/domain/projects/schema"
import { apiRequests, serveApi } from "../../test/api.ts"
import { type Notice, setToaster } from "../toast.ts"
import type { EntityActionData } from "./entity.ts"
import type { ActionContext } from "./run.ts"
import type { EntityAction, EntityTarget } from "./types.ts"

// Loaded after dom.ts registers the Lingui macro mock; static imports evaluate too early.
const { entityActions } = await import("./entity.ts")

const ME = "user-me" as UserId
const OTHER = "user-other" as UserId

const makeDoc = (overrides: Partial<DocNode> = {}): DocNode => ({
  id: "01a227e4-937b-75e0-9654-679cafea78d5" as DocId,
  parentId: "space-1" as EntityId,
  projectId: null,
  title: "Spec",
  icon: null,
  position: "a",
  restricted: false,
  reviewEveryDays: null,
  ownerUserId: null,
  verifiedAt: null,
  lastEditedAt: null,
  updatedAt: new Date(0),
  createdBy: OTHER,
  version: 1,
  dailyDate: null,
  personal: false,
  properties: {},
  aliases: [],
  ...overrides,
})

const me = { userId: ME, role: "member" } as Me

let notices: Array<Notice> = []
let noticed = Promise.withResolvers<Notice>()
let visited = Promise.withResolvers<string>()
const context = (): ActionContext => ({
  queryClient: new QueryClient(),
  navigate: (href) => visited.resolve(href),
})

beforeEach(() => {
  serveApi(() => undefined)
  notices = []
  noticed = Promise.withResolvers<Notice>()
  visited = Promise.withResolvers<string>()
  setToaster((notice) => {
    notices.push(notice)
    noticed.resolve(notice)
  })
})
afterEach(() => {
  setToaster(() => undefined)
  window.history.replaceState(null, "", "/")
})

const find = (
  target: EntityTarget,
  id: string,
  data: EntityActionData = { me },
): EntityAction | undefined =>
  entityActions(context(), target, data)
    .flat()
    .find((action) => action.id === id)

const docDelete = (doc: DocNode, myRole: DocDetail["myRole"], children: Array<DocNode> = []) =>
  find({ kind: "doc", doc }, "delete", {
    me,
    doc: {
      detail: { data: { myRole } as DocDetail, pending: false },
      tree: { data: [doc, ...children], pending: false },
    },
  })

describe("doc delete", () => {
  test("is for its creator and for managers; other editors see why not", () => {
    expect(docDelete(makeDoc({ createdBy: ME }), "editor")?.disabled).toBe(false)
    expect(docDelete(makeDoc(), "manager")?.disabled).toBe(false)
    const refused = docDelete(makeDoc(), "editor")
    expect(refused?.disabled).toBe(true)
    expect(refused?.disabledReason).toBe("Only the creator or a manager can delete this doc")
  })

  test("names how many sub-docs go with it", () => {
    const doc = makeDoc()
    const child = (id: string) => makeDoc({ id: id as DocId, parentId: doc.id, title: id })
    expect(docDelete(doc, "manager")?.confirm?.title).toBe("Delete “Spec”?")
    expect(docDelete(doc, "manager", [child("d2")])?.confirm?.title).toBe(
      "Delete “Spec” and its 1 sub-doc?",
    )
    expect(docDelete(doc, "manager", [child("d2"), child("d3"), child("d4")])?.confirm?.title).toBe(
      "Delete “Spec” and its 3 sub-docs?",
    )
  })

  test("leaves the open doc for its parent's place once deleted", async () => {
    const doc = makeDoc({ createdBy: ME })
    window.history.replaceState(null, "", `/docs/${doc.id}`)
    const deletePath = `/api/docs/${doc.id}/delete`
    serveApi(({ url }) =>
      url.pathname === deletePath ? new Response(null, { status: 200 }) : undefined,
    )
    docDelete(doc, "editor")?.run?.()
    expect(await visited.promise).toBe("/docs")
    expect(apiRequests.some((request) => request.url.pathname === deletePath)).toBe(true)
    expect(notices.map((notice) => notice.title)).toContain("Doc deleted")
  })
})

describe("a project's delete", () => {
  const project = {
    id: "00000000-0000-4000-8000-0000000000a1",
    key: "OPS",
    name: "Operations",
    status: "active",
  } as ProjectSummary

  test("asks for the key and runs onDeleted once the server agreed", async () => {
    const deleted = Promise.withResolvers<void>()
    const onDeleted = () => deleted.resolve()
    const remove = find({ kind: "project", project, onDeleted }, "delete")
    expect(remove?.confirm?.typeToConfirm).toBe("OPS")
    serveApi(({ url }) =>
      url.pathname === `/api/projects/${project.id}/delete`
        ? new Response(null, { status: 204 })
        : undefined,
    )
    remove?.run?.()
    await deleted.promise
  })

  test("says why when the server refuses", async () => {
    serveApi(({ url }) =>
      url.pathname === `/api/projects/${project.id}/delete`
        ? Response.json(
            { _tag: "Forbidden", action: "project.delete", message: "no" },
            { status: 403 },
          )
        : undefined,
    )
    find({ kind: "project", project }, "delete")?.run?.()
    expect(await noticed.promise).toEqual({
      title: "You don't have permission to do that.",
      tone: "error",
    })
  })
})
