/**
 * A task's tracking over `/api/components/github/tasks/:taskId/…`, for the task screen: what it
 * tracks and why it is paused, adding (by hand, or from a card's action with the card's address)
 * and removing items, the tracker's agreement to share a private item's title and assignees (with
 * who can see the task, to show before asking), and the suggestions of items that name the task's
 * key.
 */
import type { ServerHost } from "@audit/component-sdk/server"
import type { Tracking } from "./tracking.ts"

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  })

const item = (params: Readonly<Record<string, string>>) => {
  const repository = Number(params.repository)
  const number = Number(params.number)
  return Number.isSafeInteger(repository) && Number.isSafeInteger(number)
    ? { host: params.host ?? "", repository, number }
    : null
}

export const registerTrackingRoutes = (host: ServerHost, tracking: Tracking): void => {
  host.http.route("GET", "/tasks/:taskId/tracking", async ({ params, user }) => {
    const view = await tracking.view(user.id, params.taskId ?? "")
    return view === null ? json({ message: "No such task" }, 404) : json(view)
  })

  host.http.route("GET", "/tasks/:taskId/tracking/audience", async ({ params, user }) => {
    const audience = await tracking.audience(user.id, params.taskId ?? "")
    return audience === null ? json({ message: "No such task" }, 404) : json(audience)
  })

  host.http.route("POST", "/tasks/:taskId/tracking", async ({ params, person, request }) => {
    const body = (await request.json().catch(() => ({}))) as { url?: unknown; share?: unknown }
    if (typeof body.url !== "string" || body.url.length > 2000) {
      return json({ message: "Give the address of an issue or pull request" }, 400)
    }
    const refused = await tracking.add(person, params.taskId ?? "", body.url, body.share === true)
    if (refused !== null) return json({ message: refused.message }, refused.status)
    return json(await tracking.view(person.userId, params.taskId ?? ""), 201)
  })

  host.http.route(
    "DELETE",
    "/tasks/:taskId/tracking/:host/:repository/:number",
    async ({ params, user }) => {
      const target = item(params)
      if (target === null) return json({ message: "No such item" }, 404)
      const removed = await tracking.remove(
        user.id,
        params.taskId ?? "",
        target.host,
        target.repository,
        target.number,
      )
      return removed
        ? new Response(null, { status: 204 })
        : json({ message: "You may not change this task" }, 403)
    },
  )

  host.http.route(
    "PUT",
    "/tasks/:taskId/tracking/:host/:repository/:number/share",
    async ({ params, user, request }) => {
      const target = item(params)
      const body = (await request.json().catch(() => ({}))) as { share?: unknown }
      if (target === null || typeof body.share !== "boolean")
        return json({ message: "Say whether to share" }, 400)
      const changed = await tracking.share(
        user.id,
        params.taskId ?? "",
        target.host,
        target.repository,
        target.number,
        body.share,
      )
      return changed
        ? new Response(null, { status: 204 })
        : json({ message: "Only who tracks the item may share it" }, 403)
    },
  )

  host.http.route(
    "POST",
    "/tasks/:taskId/suggestions/:host/:repository/:number/dismiss",
    async ({ params, user }) => {
      const target = item(params)
      if (target === null) return json({ message: "No such item" }, 404)
      const dismissed = await tracking.dismiss(
        user.id,
        params.taskId ?? "",
        target.host,
        target.repository,
        target.number,
      )
      return dismissed
        ? new Response(null, { status: 204 })
        : json({ message: "You may not change this task" }, 403)
    },
  )
}
