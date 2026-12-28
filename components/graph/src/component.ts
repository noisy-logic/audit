/**
 * The graph component's server: the graph a person may read (the workspace's, a project's, a
 * doc's neighbourhood), the node types to filter by, their saved layouts, and the addresses of the
 * built-in graph's pages. Everything it reaches of Audit goes through `host`; it keeps no copy of
 * core's links, so nothing it answers can be older or wider than what the person may read now.
 */
import type { ComponentServer, ComponentUserRequest, ServerHost } from "@audit/component-sdk/server"
import { type NodeTypes, nodeTypes, readFolders, readGraph } from "./graph.ts"
import { answering, invalid, isUuid, json, readJson } from "./http.ts"
import { checkLayout, checkLayoutPatch, createLayouts } from "./layouts.ts"
import { type GraphDefaults, parseGraphQuery } from "./query.ts"

/**
 * The node types known now, and what the person's settings choose for a graph that names no
 * depth or types; both read at once.
 */
const defaultsFor = async (
  host: ServerHost,
  userId: string,
): Promise<{ readonly known: NodeTypes; readonly defaults: GraphDefaults }> => {
  const [settings, known] = await Promise.all([host.settings.user(userId).all(), nodeTypes(host)])
  return {
    known,
    defaults: {
      depth: settings["depth"] === "2" ? 2 : 1,
      types: [
        ...known.scope,
        ...(settings["people"] === false ? [] : ["user"]),
        // Folders and files show once something in the graph links to them.
        "folder",
        "file",
        ...(settings["tags"] === false ? [] : ["tag"]),
      ],
    },
  }
}

const projectParam = (value: unknown) => {
  if (value === undefined || value === null || value === "") return null
  if (!isUuid(value)) throw invalid("projectId", "is not an id")
  return value
}

/** Changes of a doc that can change what it links to, or how its node reads. */
const LINKING_DOC_CHANGES: Readonly<Record<string, true>> = {
  created: true,
  renamed: true,
  edited: true,
  deleted: true,
  restored: true,
  moved: true,
}

/** A redirect to its page, keeping only the query it understands. */
const redirect = (path: string, query: URLSearchParams) => {
  const kept = new URLSearchParams()
  for (const name of ["project", "root", "layout"]) {
    const value = query.get(name)
    if (value !== null && /^[\p{L}\p{M}\p{N}-]{1,64}$/u.test(value)) kept.set(name, value)
  }
  const search = kept.toString()
  return new Response(null, {
    status: 302,
    headers: { location: search === "" ? path : `${path}?${search}` },
  })
}

export const createGraphServer = (): ComponentServer => ({
  register: (host: ServerHost) => {
    const layouts = createLayouts(host)
    const route = (
      method: "GET" | "POST" | "PUT" | "DELETE",
      path: string,
      handle: (request: ComponentUserRequest) => Promise<Response>,
    ) => host.http.route(method, path, answering(host.log, handle), { maxBodyBytes: 1_048_576 })

    route("GET", "/graph", async ({ query, user }) => {
      const { known, defaults } = await defaultsFor(host, user.id)
      return json(await readGraph(host, user.id, parseGraphQuery(query, defaults), known))
    })

    route("GET", "/types", async ({ user }) => {
      const { known, defaults } = await defaultsFor(host, user.id)
      return json({ types: known.all, defaults })
    })

    route("GET", "/folders", async ({ query, user }) => {
      const projectId = projectParam(query.get("projectId"))
      return json(await readFolders(host, user.id, projectId ?? undefined))
    })

    // An open graph follows its links: what links to an item changed, or a doc's own text (and so
    // the links it makes) did. Only ids go out, to those who may read the item.
    const linksChanged = (itemId: string) =>
      host.realtime.publish({ to: "readers", itemId }, "links", { itemId })
    host.events.on("BacklinksChanged", async (event) => {
      if (event.entityId !== null) await linksChanged(event.entityId)
    })
    host.events.on("DocChanged", async (event) => {
      if (LINKING_DOC_CHANGES[event.data.kind] === true) await linksChanged(event.data.docId)
    })

    route("GET", "/layouts", async ({ query, user }) =>
      json(await layouts.list(user.id, projectParam(query.get("projectId")))),
    )
    route("POST", "/layouts", async ({ request, user }) => {
      const body = await readJson(request)
      const projectId =
        typeof body === "object" && body !== null && "projectId" in body
          ? projectParam(body.projectId)
          : null
      const id = await layouts.create(user.id, projectId, checkLayout(body))
      return json({ id }, 201)
    })
    route("GET", "/layouts/:layoutId", async ({ params, user }) =>
      json(await layouts.get(user.id, params["layoutId"] ?? "")),
    )
    route("PUT", "/layouts/:layoutId", async ({ params, request, user }) => {
      await layouts.update(
        user.id,
        params["layoutId"] ?? "",
        checkLayoutPatch(await readJson(request)),
      )
      return json(await layouts.get(user.id, params["layoutId"] ?? ""))
    })
    route("DELETE", "/layouts/:layoutId", async ({ params, user }) => {
      await layouts.remove(user.id, params["layoutId"] ?? "")
      return new Response(null, { status: 204 })
    })

    // The built-in graph's pages, kept in bookmarks, lead to its page with the same filters.
    host.http.hook("GET", "/graph", async ({ query }) => redirect(`/x/${host.id}/`, query))
    host.http.hook("GET", "/p/:slug/graph", async ({ params, query }) => {
      const slug = params["slug"] ?? ""
      return /^[\p{L}\p{M}\p{N}-]{1,64}$/u.test(slug)
        ? redirect(`/p/${slug}/x/${host.id}/graph`, query)
        : redirect(`/x/${host.id}/`, query)
    })
  },
})
