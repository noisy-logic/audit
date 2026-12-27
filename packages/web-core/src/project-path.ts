import { parseTaskRef, readSlug, taskRef } from "@audit/domain/projects/refs"
import type { ProjectSummary } from "@audit/domain/projects/schema"
import { taskHref } from "./entity-links.ts"

/**
 * The canonical address for a `/p/<slug>…` href, or `null` when it already is one. A slug typed in
 * any case or with accents (`/p/São-Paulo/t/1`) leads to the one slugs are made as
 * (`/p/sao-paulo/t/1`); the bare project address (`/p/engineering`) opens its board. The rest of
 * the path, the query and the hash are kept. An old slug of a renamed project is corrected by the
 * server's answer (`BoardPage.slug`), which only it knows.
 */
export const canonicalProjectHref = (href: string): string | null => {
  const url = new URL(href, "http://app.invalid")
  const [, scope, typed, ...rest] = url.pathname.split("/")
  if (scope !== "p" || typed === undefined || typed === "") return null
  const slug = readSlug(decodeURIComponent(typed))
  if (slug === null) return null
  const canonical = encodeURIComponent(slug)
  const path = rest.filter((segment, index) => segment !== "" || index < rest.length - 1)
  const tail = path.length === 0 ? "board" : path.join("/")
  const next = `/p/${canonical}/${tail}${url.search}${url.hash}`
  return canonical === typed && path.length > 0 ? null : next
}

/** A project the switcher offers, or a task it jumps to. */
export interface SwitcherRow {
  readonly id: string
  readonly label: string
  /** Found by, not shown: the project's slug. */
  readonly keywords?: string
  readonly href: string
}

/**
 * The breadcrumb's project switcher: each project the person may open, found by its name or slug
 * (also as `engineering/…`), and a task typed by its ref (`engineering#34`, or `#34` inside
 * `current`, the open project's slug) offered first.
 */
export const projectSwitcher = (
  projects: ReadonlyArray<ProjectSummary>,
  current: string | null,
  /** The project page the person is on, below `/p/<slug>/`, which the switch keeps them on. */
  page = "board",
) => {
  const open = projects.flatMap((project) =>
    project.metadataOnly || project.status === "deleted" || project.slug === null
      ? []
      : [{ id: project.id, label: project.name ?? project.slug, slug: project.slug }],
  )
  return {
    siblings: open.map((project): SwitcherRow => ({
      id: project.id,
      label: project.label,
      keywords: project.slug,
      href: `/p/${encodeURIComponent(project.slug)}/${page}`,
    })),
    jumpTo: (query: string): SwitcherRow | undefined => {
      const ref = parseTaskRef(query.trim(), current)
      if (ref === null || !open.some((project) => project.slug === ref.slug)) return undefined
      const name = taskRef(ref.slug, ref.number)
      return { id: `task:${name}`, label: name, href: taskHref(ref.slug, ref.number) }
    },
  }
}
