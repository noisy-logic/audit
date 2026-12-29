import { redirect } from "@tanstack/solid-router"
import { WORKSPACE_SPACE_ID } from "@audit/domain/docs/schema"
import type { DocId, EntityId, ProjectId } from "@audit/domain/ids"
import { docHref } from "@audit/web-core/entity-links"
import { personKey } from "@audit/web-core/person-storage"

/** The docs one workspace shows: a project's, or the workspace space's. */
export interface DocsScope {
  readonly projectId: ProjectId | null
  readonly projectSlug: string | null
  /** The parent of the top level: the project, or the space. */
  readonly scopeId: EntityId
  /** The workspace's own address, with no doc open. */
  readonly home: string
}

export const SPACE_SCOPE: DocsScope = {
  projectId: null,
  projectSlug: null,
  scopeId: WORKSPACE_SPACE_ID,
  home: "/docs",
}

export const projectScope = (project: { readonly id: ProjectId; readonly slug: string }) => ({
  projectId: project.id,
  projectSlug: project.slug,
  scopeId: project.id as EntityId,
  home: `/p/${project.slug}/docs`,
})

/** The address search the docs routes keep; everything else is dropped. */
export interface DocsSearch {
  readonly split?: string
  readonly template?: string
  readonly comment?: string
  readonly folder?: string
  readonly heading?: string
  readonly anchor?: string
}

const KEYS = ["split", "template", "comment", "folder", "heading", "anchor"] as const

export const validateDocsSearch = (search: Record<string, unknown>): DocsSearch => {
  const out: Record<string, string> = {}
  for (const key of KEYS) {
    const value = search[key]
    if (typeof value === "string" && value !== "") out[key] = value
  }
  return out
}

/**
 * How the next move of the address to a doc treats the tabs. Without one, a doc reached from
 * another doc (a link, the tree, the switcher's Enter) replaces it in its tab, as Obsidian does,
 * and a doc reached from nowhere (a reload, a typed address) gets a tab of its own.
 */
export type OpenIntent = "new-tab" | "applied"

let nextIntent: OpenIntent | null = null

export const setOpenIntent = (intent: OpenIntent): void => {
  nextIntent = intent
}

export const takeOpenIntent = (): OpenIntent | null => {
  const intent = nextIntent
  nextIntent = null
  return intent
}

/** A doc's address with the split kept, when there is one. */
export const docAddress = (
  id: DocId | string,
  projectSlug: string | null,
  split: string | null | undefined,
): string => {
  const href = docHref(id, projectSlug)
  return split === null || split === undefined ? href : `${href}?split=${split}`
}

/**
 * The split this person left beside a doc of `projectSlug`, read from the stored tabs (see
 * `web-core/docs/tabs`, which writes them on every change). Read here, small, so the doc routes can
 * put the split back into the address before the page loads.
 */
const rememberedSplit = (projectSlug: string | null): string | undefined => {
  try {
    const raw = localStorage.getItem(personKey("audit.docTabs"))
    const stored: unknown = raw === null ? null : JSON.parse(raw)
    if (typeof stored !== "object" || stored === null) return undefined
    if (!("split" in stored) || typeof stored.split !== "string") return undefined
    if (!("tabs" in stored) || !Array.isArray(stored.tabs)) return undefined
    const split = stored.split
    const tab: unknown = stored.tabs.find(
      (candidate: unknown) =>
        typeof candidate === "object" &&
        candidate !== null &&
        "id" in candidate &&
        candidate.id === split,
    )
    return typeof tab === "object" &&
      tab !== null &&
      "projectSlug" in tab &&
      tab.projectSlug === projectSlug
      ? split
      : undefined
  } catch {
    return undefined
  }
}

/**
 * A doc opened without `?split=` gets the split this person left, as Obsidian brings a workspace
 * back: thrown from the doc routes' `beforeLoad`, so the address is right before anything draws.
 */
export const restoreSplit = (
  search: DocsSearch,
  location: { readonly pathname: string; readonly searchStr: string },
  projectSlug: string | null,
): void => {
  if (search.split !== undefined) return
  const split = rememberedSplit(projectSlug)
  if (split === undefined) return
  const query = new URLSearchParams(location.searchStr)
  query.set("split", split)
  throw redirect({ href: `${location.pathname}?${query.toString()}`, replace: true })
}
