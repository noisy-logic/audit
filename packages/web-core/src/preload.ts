/**
 * The API reads the page's boot script starts before any app code has arrived
 * (`apps/web/route-preload.ts`), and how the app picks them up.
 *
 * `ROUTE_REQUESTS` lists, by route file, the URLs a route's loader asks for first; `$slug` stands for
 * the address's parameter of that name, `$me` for the person's id. The boot script requests them for the address it opens
 * (only when this browser remembers someone signed in, and never while a sign-out waits for the
 * server) and leaves the pending responses on `window.auditPreloaded`, by path and query. The
 * first API request for one of these URLs gets that response instead of going out again
 * (`takePreloaded`, called by `api.ts`), once. Whatever the first page load did not use is dropped
 * when it finishes (`discardPreloaded`), so no answer outlives the page load it was made for.
 *
 * A URL here must be exactly the one its query builds; `route-data.test.ts` checks each.
 */

export interface RouteRequests {
  readonly urls: ReadonlyArray<string>
  /**
   * The search parameters the address may carry for these requests to be the ones the page will
   * make (a board link that opens a task); any other parameter (a filter) changes them, and the
   * page asks itself. Without it, the requests do not depend on the address's search.
   */
  readonly search?: ReadonlyArray<string>
}

export const ROUTE_REQUESTS: Readonly<Record<string, RouteRequests>> = {
  // The session and the sidebar's lists (`routes/_app.tsx`).
  _app: { urls: ["/api/me", "/api/search/quick?q=", "/api/projects"] },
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
    urls: ["/api/projects/at/$slug/board", "/api/members", "/api/tags"],
    search: ["task", "comment", "new"],
  },
  // My tasks and the task list ask for their tasks by ids the boot script does not know.
  "_app.my-tasks": { urls: ["/api/members", "/api/tags"] },
  "_app.p.$slug.list": { urls: ["/api/members", "/api/tags"] },
  "_app.docs.index": { urls: ["/api/docs/space"], search: ["folder"] },
  "_app.docs.$docId": {
    urls: ["/api/docs/$docId", "/api/docs/space"],
    search: ["split", "heading", "anchor", "comment", "template"],
  },
  "_app.p.$slug.docs.$docId": {
    urls: ["/api/docs/$docId"],
    search: ["split", "heading", "anchor", "comment", "template"],
  },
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
 * The boot script's response for this request, taken so nothing else gets it; `undefined` when
 * there is none (any method but GET, another origin, another URL, or already taken).
 */
export const takePreloaded = (
  input: RequestInfo | URL,
  init: RequestInit | undefined,
): Promise<Response> | undefined => {
  const waiting = globalThis.auditPreloaded
  if (waiting === undefined || !(input instanceof URL) || (init?.method ?? "GET") !== "GET") {
    return undefined
  }
  if (input.origin !== location.origin) return undefined
  const path = input.pathname + input.search
  const response = waiting[path]
  if (response !== undefined) delete waiting[path]
  return response
}

/** Drops every response nobody took: the page load they were made for is over. */
export const discardPreloaded = (): void => {
  globalThis.auditPreloaded = undefined
}
