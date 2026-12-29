import "../../test/dom.ts"
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { QueryClient } from "@tanstack/query-core"
import type {
  DocDetail,
  DocNode,
  DocTree,
  FolderDetail,
  FolderNode,
} from "@audit/domain/docs/schema"
import type { Me } from "@audit/domain/identity/schema"
import type { DocId, EntityId, FolderId, UserId } from "@audit/domain/ids"
import type { ProjectSummary } from "@audit/domain/projects/schema"
import { apiRequests, serveApi } from "../../test/api.ts"
import { card, todo } from "../../test/board-fixtures.ts"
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
  createdAt: new Date(0),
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

const docDelete = (doc: DocNode, myRole: DocDetail["myRole"]) =>
  find({ kind: "doc", doc }, "delete", {
    me,
    doc: {
      detail: { data: { myRole } as DocDetail, pending: false },
      tree: { data: { folders: [], docs: [doc] }, pending: false },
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

  test("leaves the open doc, and Undo restores it", async () => {
    const doc = makeDoc({ createdBy: ME })
    window.history.replaceState(null, "", `/docs/${doc.id}`)
    const deletePath = `/api/docs/${doc.id}/delete`
    const restorePath = `/api/docs/${doc.id}/restore`
    const restored = Promise.withResolvers<void>()
    serveApi(({ url }) => {
      if (url.pathname === deletePath) return new Response(null, { status: 200 })
      if (url.pathname !== restorePath) return undefined
      restored.resolve()
      return Response.json(doc)
    })
    docDelete(doc, "editor")?.run?.()
    expect(await visited.promise).toBe("/docs")
    const notice = await noticed.promise
    expect(notice.title).toBe("Moved to the trash")
    expect(apiRequests.some((request) => request.url.pathname === deletePath)).toBe(true)
    notice.action?.onClick()
    await restored.promise
  })
})

const folderNode = (overrides: Partial<FolderNode> = {}): FolderNode => ({
  id: "01a227e4-937b-75e0-9654-679cafea78f1" as FolderId,
  parentId: "space-1" as EntityId,
  projectId: null,
  title: "Plans",
  position: "a",
  restricted: false,
  personal: false,
  daily: false,
  createdBy: OTHER,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  version: 1,
  ...overrides,
})

describe("folder actions", () => {
  const inside = (folder: FolderNode, count: number): DocTree => ({
    folders: [folder],
    docs: Array.from({ length: count }, (_, index) =>
      makeDoc({ id: `doc-${index}` as DocId, parentId: folder.id, title: `Doc ${index}` }),
    ),
  })
  const folderAction = (
    folder: FolderNode,
    id: string,
    myRole: FolderDetail["myRole"],
    count = 0,
  ) =>
    find({ kind: "folder", folder, onNewNote: () => undefined }, id, {
      me,
      folder: {
        detail: { data: { myRole } as FolderDetail, pending: false },
        tree: { data: inside(folder, count), pending: false },
      },
    })

  test("delete names how many items go with the folder", () => {
    expect(folderAction(folderNode(), "delete", "manager")?.confirm?.title).toBe("Delete “Plans”?")
    expect(folderAction(folderNode(), "delete", "manager", 1)?.confirm?.title).toBe(
      "Delete “Plans” and the item inside it?",
    )
    expect(folderAction(folderNode(), "delete", "manager", 3)?.confirm?.title).toBe(
      "Delete “Plans” and the 3 items inside it?",
    )
  })

  test("delete is for its creator and for managers; copying needs an editor", () => {
    expect(folderAction(folderNode(), "delete", "editor")?.disabled).toBe(true)
    expect(folderAction(folderNode({ createdBy: ME }), "delete", "editor")?.disabled).toBe(false)
    expect(folderAction(folderNode(), "duplicate", "viewer")?.disabled).toBe(true)
    expect(folderAction(folderNode(), "duplicate", "editor")?.disabled).toBe(false)
  })

  test("shows only the actions its view offers", () => {
    expect(folderAction(folderNode(), "new-note", "editor")).toBeDefined()
    expect(folderAction(folderNode(), "new-folder", "editor")).toBeUndefined()
  })
})

describe("a project's delete", () => {
  const project = {
    id: "00000000-0000-4000-8000-0000000000a1",
    slug: "operations",
    name: "Operations",
    status: "active",
  } as ProjectSummary

  test("asks for the key and runs onDeleted once the server agreed", async () => {
    const deleted = Promise.withResolvers<void>()
    const onDeleted = () => deleted.resolve()
    const remove = find({ kind: "project", project, onDeleted }, "delete")
    expect(remove?.confirm?.typeToConfirm).toBe("Operations")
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

describe("a task's delete", () => {
  test("is offered only on a card the server says the person may delete", () => {
    const offered = (canDelete: boolean) =>
      find({ kind: "task", task: card("a", todo, "a0", { canDelete }) }, "delete") !== undefined
    expect(offered(false)).toBe(false)
    expect(offered(true)).toBe(true)
  })
})

describe("a component's menu entries", () => {
  test("a menu built before they came is told when they come and when they go", async () => {
    const { registerFeatureMenuEntries } = await import("./entity.ts")
    const { offeredActionsChange } = await import("./offered-change.ts")
    const target: EntityTarget = { kind: "task", task: card("a", todo, "a0") }
    let told = 0
    const stop = offeredActionsChange.subscribe(() => told++)
    expect(find(target, "calendar:schedule")).toBeUndefined()
    const release = registerFeatureMenuEntries([
      { id: "calendar:schedule", on: ["task"], label: () => "Schedule an event", run: () => {} },
    ])
    expect(told).toBe(1)
    expect(find(target, "calendar:schedule")?.label).toBe("Schedule an event")
    release()
    expect(told).toBe(2)
    expect(find(target, "calendar:schedule")).toBeUndefined()
    stop()
  })
})
