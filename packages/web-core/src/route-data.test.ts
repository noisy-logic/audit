import "../test/dom.ts"
import { afterEach, describe, expect, test } from "bun:test"
import { QueryObserver } from "@tanstack/query-core"
import type { Me } from "@audit/domain/identity/schema"
import type { ProjectSummary } from "@audit/domain/projects/schema"
import type { BoardPage } from "@audit/domain/tasks/schema"
import { apiRequests, serveApi } from "../test/api.ts"
import { boardId, boardView, projectId } from "../test/board-fixtures.ts"
import { discardPreloaded, ROUTE_REQUESTS } from "./preload.ts"
import { boardViewQuery, labelsQuery, projectsQuery, sessionQuery } from "./queries.ts"
import { createQueryClient } from "./query-client.ts"
import {
  loadBoard,
  loadHome,
  loadMyTasks,
  loadProjectsPage,
  loadShell,
  loadTaskList,
} from "./route-data.ts"
import { projectTaskListQuery } from "./tasks/mine.ts"
import { sendRequest } from "./writes.ts"

const me: Me = {
  userId: "0190a3c4-0000-7000-8000-0000000000aa" as Me["userId"],
  email: "ana@example.test",
  displayName: "Ana",
  title: null,
  role: "member",
  timezone: "UTC",
  locale: null,
  twoFactorEnabled: false,
  twoFactorRequired: false,
  workspace: {
    name: "Workspace",
    defaultLocale: "en",
    defaultTheme: "system",
    accentColor: "#4f46e5",
    membersCanInvite: true,
    editorSourceMode: false,
  },
  editor: { sourceMode: false, vimKeys: false },
  permissions: { workspace: [], projects: [] },
}

const project: ProjectSummary = {
  id: projectId,
  slug: "engineering",
  name: "Engineering",
  status: "active",
  visibility: "workspace",
  memberRole: "editor",
  myRole: "editor",
  metadataOnly: false,
  defaultBoardId: boardId,
  leadUserId: null,
  activity: null,
  version: 1,
}

const page: BoardPage = {
  projectId,
  slug: "engineering",
  view: boardView(),
  labels: [],
  savedFilters: [],
}

/** The server's answer for each URL a route's loader asks for. */
const answers: Record<string, unknown> = {
  "/api/me": me,
  "/api/search/quick?q=": [],
  "/api/projects": [project],
  "/api/components": [],
  "/api/members": [],
  "/api/projects/at/engineering/board": page,
  [`/api/me/tasks/list?assigneeId=${me.userId}&completed=false&sort=due&sortDir=asc&limit=100`]: {
    groups: [],
    nextCursor: null,
    total: 0,
  },
  "/api/notifications?archived=false": [],
  [`/api/me/tasks?assigneeId=${me.userId}`]: { categories: [], targets: [] },
  "/api/projects/at/engineering/list?sort=position&sortDir=asc&limit=100": {
    projectId,
    slug: "engineering",
    page: { groups: [], nextCursor: null, total: 0 },
    labels: [],
    savedFilters: [],
  },
}

/** Leaves a response for every read the boot script starts on a route, as it would. */
const preloadRoute = (...routes: ReadonlyArray<string>) => {
  const waiting: Record<string, Promise<Response>> = {}
  for (const route of routes) {
    for (const url of ROUTE_REQUESTS[route]?.urls ?? []) {
      const filled = url.replace("$slug", "engineering").replace("$me", me.userId)
      waiting[filled] = Promise.resolve(Response.json(answers[filled]))
    }
  }
  globalThis.auditPreloaded = waiting
  return waiting
}

const serveAnswers = () =>
  serveApi((request) => {
    const answer = answers[request.url.pathname + request.url.search]
    return answer === undefined ? undefined : Response.json(answer)
  })

afterEach(() => {
  discardPreloaded()
  localStorage.clear()
})

describe("a first load's reads", () => {
  test("the board's loader and page use what the boot script started, and send nothing", async () => {
    serveAnswers()
    const waiting = preloadRoute("_app", "_app.p.$slug.board")
    const queryClient = createQueryClient()
    const shell = loadShell(queryClient)
    expect(await shell.session).toEqual(me)
    await shell.sidebar
    await loadBoard(queryClient, "engineering", {})
    // The page mounts its own queries on what the loader read.
    const observers = [
      new QueryObserver(queryClient, boardViewQuery(boardId, {})).subscribe(() => undefined),
      new QueryObserver(queryClient, labelsQuery(projectId)).subscribe(() => undefined),
    ]
    // A mount that asks again starts fetching as it subscribes.
    expect(queryClient.isFetching()).toBe(0)
    for (const stop of observers) stop()
    expect(apiRequests).toEqual([])
    // The installed components are the frame's read (`components/watch.ts`), not a loader's.
    expect(Object.keys(waiting)).toEqual(["/api/components"])
    expect(queryClient.getQueryData(boardViewQuery(boardId, {}).queryKey)?.boardId).toBe(boardId)
  })

  test("the project list's loader uses what the boot script started", async () => {
    serveAnswers()
    const waiting = preloadRoute("_app", "_app.projects.index")
    const queryClient = createQueryClient()
    const shell = loadShell(queryClient)
    await Promise.all([shell.session, shell.sidebar, loadProjectsPage(queryClient)])
    expect(apiRequests).toEqual([])
    expect(Object.keys(waiting)).toEqual(["/api/components"])
  })

  test("home's loader uses what the boot script started, the person's tasks among them", async () => {
    serveAnswers()
    const waiting = preloadRoute("_app", "_app.index")
    const queryClient = createQueryClient()
    const shell = loadShell(queryClient)
    await Promise.all([shell.session, shell.sidebar, loadHome(queryClient)])
    expect(apiRequests).toEqual([])
    expect(Object.keys(waiting)).toEqual(["/api/components"])
  })

  test("My tasks' loader uses what the boot script started, its tasks among them", async () => {
    serveAnswers()
    const waiting = preloadRoute("_app", "_app.my-tasks")
    const queryClient = createQueryClient()
    const shell = loadShell(queryClient)
    await Promise.all([shell.session, shell.sidebar])
    await loadMyTasks(queryClient, {}, { sort: "due", dir: "asc" })
    expect(apiRequests).toEqual([])
    expect(Object.keys(waiting)).toEqual(["/api/components"])
  })

  test("the task list's loader uses what the boot script started, by the address", async () => {
    serveAnswers()
    const waiting = preloadRoute("_app", "_app.p.$slug.list")
    const queryClient = createQueryClient()
    const shell = loadShell(queryClient)
    await Promise.all([shell.session, shell.sidebar])
    const order = { sort: "position", dir: "asc" } as const
    await loadTaskList(queryClient, "engineering", {}, order)
    const observer = new QueryObserver(
      queryClient,
      projectTaskListQuery(projectId, {}, order) as never,
    ).subscribe(() => undefined)
    expect(queryClient.isFetching()).toBe(0)
    observer()
    expect(apiRequests).toEqual([])
    expect(Object.keys(waiting)).toEqual(["/api/components"])
  })

  test("a board seen before is read by its ids, not by key", async () => {
    serveAnswers()
    const queryClient = createQueryClient()
    await loadBoard(queryClient, "engineering", {})
    expect(apiRequests.map((request) => request.url.pathname)).toContain(
      "/api/projects/at/engineering/board",
    )
    serveApi((request) =>
      request.url.pathname === `/api/boards/${boardId}/view`
        ? Response.json(boardView())
        : undefined,
    )
    await loadBoard(queryClient, "engineering", { text: "bug" })
    expect(apiRequests.map((request) => request.url.pathname)).toEqual([
      `/api/boards/${boardId}/view`,
    ])
  })
})

describe("what the boot script started", () => {
  test("is used once: a second request for it goes to the server", async () => {
    serveAnswers()
    preloadRoute("_app")
    const queryClient = createQueryClient()
    await queryClient.fetchQuery(sessionQuery)
    await queryClient.fetchQuery({ ...sessionQuery, staleTime: 0 })
    expect(apiRequests.map((request) => request.url.pathname)).toEqual(["/api/me"])
  })

  test("never answers a read with something older than a write the page just made", async () => {
    preloadRoute("_app")
    const renamed = { ...project, name: "Platform", version: 2 }
    serveApi((request) =>
      request.url.pathname === "/api/projects"
        ? Response.json(request.method === "GET" ? [renamed] : renamed)
        : undefined,
    )
    await sendRequest(globalThis.fetch, `/api/projects/${projectId}`, {
      method: "PATCH",
      body: JSON.stringify({ name: "Platform" }),
    })
    const queryClient = createQueryClient()
    expect((await queryClient.fetchQuery(projectsQuery))[0]?.name).toBe("Platform")
    expect(apiRequests.map((request) => `${request.method} ${request.url.pathname}`)).toEqual([
      `PATCH /api/projects/${projectId}`,
      "GET /api/projects",
    ])
  })

  test("is not kept past the page load it was made for: after a sign-out the server answers", async () => {
    // Someone else's session answers from here on; the first person's answers are dropped.
    serveApi(() =>
      Response.json({ _tag: "Unauthorized", message: "Not signed in" }, { status: 401 }),
    )
    preloadRoute("_app")
    discardPreloaded()
    const queryClient = createQueryClient()
    expect(await queryClient.fetchQuery(sessionQuery)).toBeNull()
    expect(apiRequests.map((request) => request.url.pathname)).toEqual(["/api/me"])
  })
})
