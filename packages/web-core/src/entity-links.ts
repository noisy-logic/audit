import type { Backlink, EntityRef } from "@audit/domain/docs/schema"
import type { DocId } from "@audit/domain/ids"
import { displayTaskRef } from "@audit/domain/projects/refs"

/** Route for a task; `number` is the task number within its project. */
export const taskHref = (projectSlug: string, number: number | string) =>
  `/p/${projectSlug}/t/${number}`

/** A task the reader may read; `projectSlug` is `null` when they may not see its project. */
interface NamedTask {
  readonly id: string
  readonly projectSlug: string | null
  readonly number: number
}

/**
 * Where a task opens: under its project, or by its id (`/t/<id>`) for a reader who may read the
 * task but not see its project, whose name may be confidential.
 */
export const taskPageHref = (task: NamedTask) =>
  task.projectSlug === null ? `/t/${task.id}` : taskHref(task.projectSlug, task.number)

/** How a task is named: `engineering#34`, or `#34` when the reader may not see its project. */
export const taskName = (task: Omit<NamedTask, "id">) =>
  displayTaskRef(task.projectSlug, task.number)

/** Route for a doc; project docs live under their project, space docs under `/docs`. */
export const docHref = (id: string, projectSlug: string | null) =>
  projectSlug === null ? `/docs/${id}` : `/p/${projectSlug}/docs/${id}`

/** Route for a folder: the docs explorer of its project, or of the space, showing it. */
export const folderHref = (id: string, projectSlug: string | null) =>
  `${projectSlug === null ? "/docs" : `/p/${projectSlug}/docs`}?folder=${id}`

/**
 * Route for a heading or block of a doc (`anchor`: a heading id, or `^` and a block id): the doc
 * page scrolls to the block once the doc has loaded.
 */
export const docAnchorHref = (id: string, projectSlug: string | null, anchor: string) =>
  `${docHref(id, projectSlug)}?anchor=${encodeURIComponent(anchor.startsWith("^") ? anchor.slice(1) : anchor)}`

/** Route for a channel. */
export const channelHref = (channelId: string) => `/c/${channelId}`

/** Route for a message, opened as its thread. */
export const messageHref = (channelId: string, messageId: string) =>
  `/c/${channelId}/t/${messageId}`

/** Where a feature's item type opens (`registerWebFeature`, `items`). */
export interface ItemRoute {
  /** The item's page; `startsAt` is there when the reference has it (a dated item's day). */
  readonly href: (item: { readonly id: string; readonly startsAt?: string | undefined }) => string
  /** A note that links to the item follows its changes live (`linkedEntityScope`). */
  readonly live?: boolean
}

const itemRoutes = new Map<string, ItemRoute>()

/** The route a feature registered for an item type, if any. */
export const itemRouteOf = (type: string | undefined): ItemRoute | undefined =>
  type === undefined ? undefined : itemRoutes.get(type)

/**
 * Adds a feature's item routes by type until the returned function is called.
 * `registerWebFeature` calls it.
 */
export const registerItemRoutes = (routes: Readonly<Record<string, ItemRoute>>): (() => void) => {
  const added = Object.entries(routes)
  for (const [type, route] of added) itemRoutes.set(type, route)
  return () => {
    for (const [type, route] of added) if (itemRoutes.get(type) === route) itemRoutes.delete(type)
  }
}

/**
 * Route for an entity reference, or `undefined` when it has no page
 * (restricted, deleted, or a type without a route such as teams).
 */
export const entityHref = (ref: EntityRef): string | undefined => {
  if (ref.restricted || ref.deleted) return undefined
  switch (ref.type) {
    case "task":
      return ref.number === undefined
        ? undefined
        : taskPageHref({ id: ref.id, projectSlug: ref.projectSlug ?? null, number: ref.number })
    case "doc":
      return docHref(ref.id, ref.projectSlug ?? null)
    case "folder":
      return folderHref(ref.id, ref.projectSlug ?? null)
    case "project":
    case "board":
      return ref.projectSlug !== undefined ? `/p/${ref.projectSlug}/board` : undefined
    case "channel":
      return channelHref(ref.id)
    case "message":
      return ref.channelId !== undefined ? messageHref(ref.channelId, ref.id) : undefined
    case "user":
      return `/dm/${ref.id}`
    default:
      return itemRouteOf(ref.type)?.href(ref)
  }
}

/** The doc a route path shows (`/docs/<id>` or `/p/<slug>/docs/<id>`) and the project slug of any `/p/<slug>` path. */
export const docLocation = (
  pathname: string,
): { readonly docId: DocId | null; readonly projectSlug: string | null } => {
  const match = /^(?:\/p\/[^/]+)?\/docs\/([^/]+)\/?$/.exec(pathname)
  const projectSlug = /^\/p\/([^/]+)/.exec(pathname)?.[1] ?? null
  return { docId: (match?.[1] as DocId | undefined) ?? null, projectSlug }
}

/**
 * Link props for an app-relative href that may carry a query (`/docs?folder=…`): the router
 * matches `to` against route paths only, so the query goes in `search`.
 */
export const linkTo = (
  href: string,
): { readonly to: string; readonly search: Record<string, string> } => {
  const url = new URL(href, "http://app.invalid")
  return { to: url.pathname, search: Object.fromEntries(url.searchParams) }
}

/**
 * Where a backlink's source opens: a doc, a task, a message in its thread, a feature's item, and a
 * comment on the task or doc it is on (`?comment=` names it, for the page to scroll to).
 * `undefined` for a source without a page.
 */
export const backlinkHref = (item: Backlink): string | undefined => {
  switch (item.sourceType) {
    case "doc":
      return docHref(item.sourceId, item.projectSlug ?? null)
    case "task":
      return item.number === undefined
        ? undefined
        : taskPageHref({
            id: item.sourceId,
            projectSlug: item.projectSlug ?? null,
            number: item.number,
          })
    case "message":
      return item.channelId !== undefined ? messageHref(item.channelId, item.sourceId) : undefined
    case "comment": {
      const comment = `comment=${item.sourceId}`
      if (item.parentType === "task" && item.parentId !== undefined && item.number !== undefined) {
        const task = {
          id: item.parentId,
          projectSlug: item.projectSlug ?? null,
          number: item.number,
        }
        return `${taskPageHref(task)}?${comment}`
      }
      if (item.parentType === "doc" && item.parentId !== undefined)
        return `${docHref(item.parentId, item.projectSlug ?? null)}?${comment}`
      return undefined
    }
    default:
      // A feature whose web half has not registered yet: the path its server resolved.
      return itemRouteOf(item.sourceType)?.href({ id: item.sourceId }) ?? item.href
  }
}

/**
 * Opens an app href: stored files (`/files/<id>`, a search hit's preview) are served by the server
 * outside the app's routes, so they open in a new tab; everything else goes through `push`.
 */
export const openHref = (href: string, push: (href: string) => void): void => {
  if (href.startsWith("/files/")) window.open(href, "_blank", "noopener")
  else push(href)
}
