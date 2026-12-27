import { Plural, Trans, useLingui } from "@lingui/react/macro"
import { t as tMacro } from "@lingui/core/macro"
import { useQuery } from "@tanstack/react-query"
import { createFileRoute, Link, Outlet, redirect, useMatchRoute } from "@tanstack/react-router"
import type { ProjectId } from "@audit/domain/ids"
import { Badge } from "@audit/ui/badge.tsx"
import { Button } from "@audit/ui/button.tsx"
import { Skeleton } from "@audit/ui/skeleton.tsx"
import { FolderX } from "lucide-react"
import { EntityActionsButton } from "../components/actions/entity-menu.tsx"
import { ProjectKey } from "../components/project-key.tsx"
import { EmptyState, ErrorMessage, PageBody, PageHeader, Pending } from "../components/feedback.tsx"
import { canonicalProjectHref } from "@audit/web-core/project-path"
import { projectQuery, projectsQuery } from "@audit/web-core/queries"
import { useRealtimeScopes } from "../lib/realtime.ts"
import { useRecordRecent } from "../lib/search.ts"

export const Route = createFileRoute("/_app/p/$key")({
  // `/p/eng/t/1` and the bare `/p/ENG` lead to the canonical address, so links typed by hand work.
  beforeLoad: ({ location }) => {
    const href = canonicalProjectHref(location.href)
    if (href !== null) throw redirect({ href, replace: true })
  },
  staticData: {
    crumb: ({ params, projects }) => {
      const key = params["key"] ?? ""
      const project = projects?.find((candidate) => candidate.key === key)
      return [
        { label: tMacro`Projects`, to: "/projects" },
        {
          label: project === undefined ? key : `${key} ${project.name}`,
          to: `/p/${key}/board`,
          switcher: { kind: "project", projectKey: key },
        },
      ]
    },
  },
  component: ProjectLayout,
})

/**
 * Resolves the key in the URL to a project id via the caller's visible projects. The project's
 * views (board, list, …) are in the sidebar's project view.
 */
function ProjectLayout() {
  const { key } = Route.useParams()
  useRealtimeScopes([`project:${key}`])
  const projects = useQuery(projectsQuery)
  const summary = projects.data?.find((project) => project.key === key)
  // Opening a project lists it under the sidebar's Recents.
  useRecordRecent(summary?.id)
  const matchRoute = useMatchRoute()
  // Docs and graph use the whole content area (`fullBleed`), a task page leads with the task and
  // settings use the settings column with its own header: no project header around them. Each
  // resolves the project itself.
  const bare =
    matchRoute({ to: "/p/$key/docs", params: { key }, fuzzy: true }) !== false ||
    matchRoute({ to: "/p/$key/graph", params: { key } }) !== false ||
    matchRoute({ to: "/p/$key/settings", params: { key } }) !== false ||
    matchRoute({ to: "/p/$key/t/$number", fuzzy: true }) !== false

  if (bare) return <Outlet />

  if (projects.isPending) return <ProjectSkeleton />
  if (projects.isError) {
    return <ErrorMessage error={projects.error} onRetry={() => void projects.refetch()} />
  }
  if (summary === undefined) return <ProjectNotFound />
  return <ProjectHeader projectId={summary.id} />
}

/** The header's size while the project loads, so the page below does not jump. */
function ProjectSkeleton() {
  return (
    <Pending>
      <div aria-busy="true" className="mb-6 space-y-2 border-b border-hairline pb-4">
        <Skeleton className="h-8 w-64 max-w-full" />
        <Skeleton className="h-5 w-32" />
      </div>
    </Pending>
  )
}

function ProjectNotFound() {
  const { t } = useLingui()
  return (
    <EmptyState
      icon={FolderX}
      title={t`This project does not exist or you cannot see it.`}
      description={t`Ask a project manager for access, or pick another project.`}
      action={<Button render={<Link to="/projects" />}>{t`All projects`}</Button>}
    />
  )
}

function ProjectHeader({ projectId }: { readonly projectId: ProjectId }) {
  const { t } = useLingui()
  const { key } = Route.useParams()
  const detail = useQuery(projectQuery(projectId))
  // The board and the calendar bound their height (they scroll inside); other project pages grow
  // with their content so <main> scrolls them and its bottom padding clears the mobile tab bar.
  const matchRoute = useMatchRoute()
  const bounded =
    matchRoute({ to: "/p/$key/board", params: { key } }) !== false ||
    matchRoute({ to: "/p/$key/calendar", params: { key } }) !== false

  if (detail.isPending) return <ProjectSkeleton />
  if (detail.isError) {
    return <ErrorMessage error={detail.error} onRetry={() => void detail.refetch()} />
  }

  const project = detail.data
  return (
    <PageBody width="fill" className={bounded ? "min-h-0" : ""}>
      <PageHeader
        title={project.name}
        badges={
          <>
            <ProjectKey value={project.key} />
            {project.status === "archived" && (
              <Badge variant="secondary">
                <Trans>Archived</Trans>
              </Badge>
            )}
          </>
        }
        description={
          <Plural value={project.openTaskCount} one="# open task" other="# open tasks" />
        }
        actions={
          <EntityActionsButton target={{ kind: "project", project }} label={t`Project actions`} />
        }
      />
      <Outlet />
    </PageBody>
  )
}
