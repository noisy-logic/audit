/**
 * The API reads the page's boot script starts before any app code has arrived
 * (`apps/web/route-preload.ts`), and how the app picks them up.
 *
 * `ROUTE_REQUESTS` lists, by route file, the URLs a route's loader asks for first; `$slug` stands for
 * the address's parameter of that name, `$me` for the person's id. The boot script requests them for
 * the address it opens (only when this browser remembers someone signed in, or only when it does
 * not for a route marked `signedOut`, and never while a sign-out waits for the server) and leaves
 * the pending responses on `window.auditPreloaded`, by path and query. The
 * first API request for one of these URLs gets that response instead of going out again
 * (`takePreloaded`, called by `api.ts`), once. Whatever nobody took is dropped a moment after the
 * first route resolved (`HELD_MS`; parts of the page read as they mount), and at once when the page
 * writes or a realtime event arrives (`discardHeld`): no answer outlives the page load it was made
 * for, and none is older than a change the page already knows of.
 *
 * A URL here must be exactly the one its query builds; `route-data.test.ts` checks each.
 *
 * The app starts reads ahead the same way once it runs (`readAhead`): the first reads an installed
 * component names for its page go out with the page's code instead of after it.
 */

export interface RouteRequests {
  readonly urls: ReadonlyArray<string>
  /**
   * The search parameters the address may carry for these requests to be the ones the page will
   * make (a board link that opens a task); any other parameter (a filter) changes them, and the
   * page asks itself. Without it, the requests do not depend on the address's search.
   */
  readonly search?: ReadonlyArray<string>
  /** Started only for someone this browser does not remember signed in: the sign-in page's. */
  readonly signedOut?: true
  /**
   * By URL: a choice this browser keeps (its `localStorage` key, `$me` standing for the person's
   * id, and the value) under which the page asks for something else, so the read is not started.
   */
  readonly unless?: Readonly<Record<string, readonly [key: string, value: string]>>
}

export const ROUTE_REQUESTS: Readonly<Record<string, RouteRequests>> = {
  // The session, the sidebar's lists (`routes/_app.tsx`) and the installed components, whose
  // entries the frame loads (`components/watch.ts`). Not Chat's unread count: chat's own pages
  // never ask for it, and an answer nobody takes stays open until the page load is over.
  _app: { urls: ["/api/me", "/api/search/quick?q=", "/api/projects", "/api/components"] },
  "_app.projects.index": { urls: ["/api/members"] },
  // Home: the person's open tasks soonest due first (`homeTasksQuery`), their inbox, the people.
  "_app.index": {
    urls: [
      "/api/me/tasks/list?assigneeId=$me&completed=false&sort=due&sortDir=asc&limit=100",
      "/api/notifications?archived=false",
      "/api/members",
    ],
  },
  // The archive (`view=archived`) asks for another list.
  "_app.inbox": { urls: ["/api/notifications?archived=false", "/api/members"], search: ["item"] },
  // The hits' request depends on the types this interface opens, known once the app runs.
  "_app.search": { urls: ["/api/members"] },
  "_app.p.$slug.board": {
    urls: ["/api/projects/at/$slug/board", "/api/members"],
    search: ["task", "comment", "new"],
  },
  // My tasks in its board layout (`myTasksViewQuery`), unless this person last chose the list.
  "_app.my-tasks": {
    urls: ["/api/me/tasks?assigneeId=$me", "/api/members"],
    search: ["task", "comment", "new"],
    unless: { "/api/me/tasks?assigneeId=$me": ["audit.myTasks.layout.$me", "list"] },
  },
  // The task list by address, as the board (`loadTaskList`), in its first order.
  "_app.p.$slug.list": {
    urls: ["/api/projects/at/$slug/list?sort=position&sortDir=asc&limit=100", "/api/members"],
    search: ["task", "comment", "new"],
  },
  "_app.admin.members": { urls: ["/api/members", "/api/admin/signups"] },
  // A task's page: the task with its subtasks (`taskPageQuery`), and the people it names.
  "_app.p.$slug.t.$number": {
    urls: ["/api/projects/at/$slug/tasks/$number", "/api/members"],
    search: ["comment"],
  },
  "_app.docs.index": { urls: ["/api/docs/space"], search: ["folder"] },
  // A doc: its node, its saved text drawn until the live copy syncs (`docTextQuery`), the explorer.
  "_app.docs.$docId": {
    urls: ["/api/docs/$docId", "/api/docs/$docId/text", "/api/docs/space"],
    search: ["split", "heading", "anchor", "comment", "template"],
  },
  "_app.p.$slug.docs.$docId": {
    urls: ["/api/docs/$docId", "/api/docs/$docId/text"],
    search: ["split", "heading", "anchor", "comment", "template"],
  },
  // Whether the workspace is set up yet, and how people sign in (`routes/sign-in.tsx`).
  "sign-in": { urls: ["/api/setup", "/api/auth/provider"], signedOut: true },
  "_app._chat": { urls: ["/api/chat/channels"] },
  "_app._chat.c.$channelId": {
    urls: ["/api/chat/channels/$channelId", "/api/chat/channels/$channelId/messages?limit=50"],
    search: ["pane"],
  },
}

declare global {
  /** The boot script's pending responses, by path and query; gone once the first load is over. */
  var auditPreloaded: Record<string, Promise<Response>> | undefined
}

/**
 * The response the boot script, or a read ahead, has for this request, taken so nothing else gets
 * it; `undefined` when there is none (any method but GET, another origin, another URL, or already
 * taken).
 */
export const takePreloaded = (
  input: RequestInfo | URL,
  init: RequestInit | undefined,
): Promise<Response> | undefined => {
  if (!(input instanceof URL) || (init?.method ?? "GET") !== "GET") return undefined
  if (input.origin !== location.origin) return undefined
  const path = input.pathname + input.search
  const waiting = globalThis.auditPreloaded
  const response = waiting?.[path]
  if (waiting !== undefined && response !== undefined) {
    delete waiting[path]
    return response
  }
  const early = ahead.get(path)
  ahead.delete(path)
  return early
}

/** Lets go of an answer nobody will read: left unread, it keeps its connection to the server open. */
const release = (response: Promise<Response>): void => {
  response.then((answer) => answer.body?.cancel()).catch(() => undefined)
}

/** Drops every response of the boot script nobody took: the page load they were made for is over. */
export const discardPreloaded = (): void => {
  const waiting = globalThis.auditPreloaded
  globalThis.auditPreloaded = undefined
  for (const response of Object.values(waiting ?? {})) release(response)
}

/**
 * How long (ms) an answer read ahead (by the boot script, or `readAhead`) waits to be taken: its
 * page draws within a moment, or not.
 */
export const HELD_MS = 10_000

/** Reads started ahead of the code that makes them, by path and query (`readAhead`). */
const ahead = new Map<string, Promise<Response>>()

/**
 * Starts the GET of `path` (and query) on this origin for the first API request of the same URL
 * to take (`takePreloaded`), unless one is already waiting. Untaken, it is dropped after a moment.
 */
export const readAhead = (path: string): void => {
  if (ahead.has(path)) return
  const response = fetch(path, { credentials: "same-origin" })
  // A failure is the request's that takes it; untaken, nobody waits for it.
  response.catch(() => undefined)
  ahead.set(path, response)
  setTimeout(() => {
    if (ahead.get(path) !== response) return
    ahead.delete(path)
    release(response)
  }, HELD_MS)
}

/**
 * Drops every answer read ahead and not taken yet, the boot script's too: the page wrote, or a
 * realtime event says something changed, and they may be older than that.
 */
export const discardHeld = (): void => {
  discardPreloaded()
  for (const response of ahead.values()) release(response)
  ahead.clear()
}
