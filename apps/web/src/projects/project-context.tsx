import { readSlug } from "@audit/domain/projects/refs"
import type { ProjectSummary } from "@audit/domain/projects/schema"
import { roleAtLeast } from "@audit/domain/roles"
import { LinkButton } from "@audit/kit/button"
import { EmptyState, ErrorState } from "@audit/kit/empty"
import { page } from "@audit/kit/recipes.ts"
import { Skeleton } from "@audit/kit/skeleton"
import { projectAtQuery, projectsQuery } from "@audit/web-core/queries"
import { subscribeScopes } from "@audit/web-core/realtime/scopes"
import { recordRecentLater } from "@audit/web-core/search"
import { t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import { useNavigate } from "@tanstack/solid-router"
import FolderX from "lucide-solid/icons/folder-x"
import {
  createContext,
  createMemo,
  createEffect,
  Match,
  onCleanup,
  Switch,
  useContext,
  type Accessor,
  type JSX,
} from "solid-js"
import { usePageTitle } from "../shell/page-title.ts"

const ProjectContext = createContext<Accessor<ProjectSummary>>()

/** The project of the page (`/p/<slug>/…`); only pages under a project layout call it. */
export const useProject = (): Accessor<ProjectSummary> => {
  const project = useContext(ProjectContext)
  if (project === undefined) throw new Error("useProject outside a project page")
  return project
}

/** What the person may do in the project: write tasks (editor and up), manage it (manager). */
export const projectRights = (project: ProjectSummary) => ({
  write: project.status === "active" && roleAtLeast(project.myRole ?? "viewer", "editor"),
  manage: roleAtLeast(project.myRole ?? "viewer", "manager"),
})

/**
 * Resolves the slug in the address to one of the person's projects, keeps the project's events
 * coming while it is open and lists it under the sidebar's recent items. An address the list does
 * not hold may be an old one of a renamed project: the server names the current one, and the page
 * moves there. A project renamed while it is open keeps its page, which moves to its new address.
 */
export const ProjectScope = (props: { address: string; children: JSX.Element }) => {
  const projects = useQuery(() => projectsQuery)
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const slug = () => readSlug(props.address)
  /** The project last shown, followed by its id when its slug changes under it. */
  let held: string | undefined
  const project = createMemo(() => {
    const list = projects.data ?? []
    const found =
      list.find((candidate) => candidate.slug !== null && candidate.slug === slug()) ??
      list.find((candidate) => candidate.id === held && candidate.slug !== null)
    held = found?.id
    return found
  })
  const moved = useQuery(() => ({
    ...projectAtQuery(props.address),
    enabled: projects.data !== undefined && project() === undefined,
  }))
  /** Replaces the address's slug, keeping the page under the project, its query and its hash. */
  const moveTo = (to: string) => {
    const { pathname, search, hash } = window.location
    const rest = pathname.replace(/^\/p\/[^/]+/, "")
    void navigate({ href: `/p/${encodeURIComponent(to)}${rest}${search}${hash}`, replace: true })
  }
  createEffect(() => {
    const to = moved.data?.slug
    if (to !== undefined && to !== slug()) moveTo(to)
  })
  createEffect(() => {
    const to = project()?.slug
    if (to != null && to !== slug()) moveTo(to)
  })
  createEffect(() => {
    const id = project()?.id
    if (id !== undefined) onCleanup(subscribeScopes([`project:${id}`]))
  })
  createEffect(() => {
    const id = project()?.id
    if (id !== undefined) onCleanup(recordRecentLater(queryClient, id))
  })
  return (
    <Switch>
      <Match when={projects.isPending}>
        <ProjectSkeleton />
      </Match>
      <Match when={project() === undefined && (moved.isFetching || moved.data !== undefined)}>
        <ProjectSkeleton />
      </Match>
      <Match when={projects.isError && projects.data === undefined}>
        <div class={page.frame}>
          <ErrorState
            page
            title={t`The project could not load`}
            description={t`Check your connection and try again.`}
            onRetry={() => void projects.refetch()}
          />
        </div>
      </Match>
      <Match when={project()}>
        {(found) => (
          <ProjectContext.Provider value={found}>{props.children}</ProjectContext.Provider>
        )}
      </Match>
      <Match when={true}>
        <ProjectNotFound />
      </Match>
    </Switch>
  )
}

const ProjectNotFound = () => {
  usePageTitle(() => t`Project not found`)
  return (
    <div class={page.frame}>
      <EmptyState
        page
        icon={FolderX}
        title={t`Project not found`}
        description={t`It may have been deleted, or you were not added to it.`}
        actions={<LinkButton href="/projects">{t`All projects`}</LinkButton>}
      />
    </div>
  )
}

/** The board's frame while the projects load: toolbar and columns where they will be. */
export const ProjectSkeleton = () => (
  <div aria-busy="true" class="flex min-h-0 flex-1 flex-col">
    {/* The board's header row: title, search and Filter, 36 px high. */}
    <div class="flex h-9 box-content items-center gap-3 px-4 py-3 md:px-8 lg:px-10">
      <Skeleton class="h-6.5 w-40" />
      <Skeleton class="h-9 w-40 max-md:hidden" />
      <Skeleton class="h-6.5 w-20 rounded-full" />
    </div>
    <div class="flex gap-3 px-4 py-4 md:px-8 lg:px-10">
      {[0, 1, 2, 3].map(() => (
        <div class="flex w-72 shrink-0 flex-col gap-2 rounded-lg bg-elevated p-2 ring-1 ring-hairline">
          <Skeleton class="m-1 h-4 w-24" />
          <Skeleton class="h-20 w-full rounded-lg" />
          <Skeleton class="h-16 w-full rounded-lg" />
        </div>
      ))}
    </div>
  </div>
)
