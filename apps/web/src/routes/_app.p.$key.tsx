import { Plural, Trans, useLingui } from "@lingui/react/macro"
import { t as tMacro } from "@lingui/core/macro"
import { useQuery } from "@tanstack/react-query"
import { createFileRoute, Outlet, useMatchRoute } from "@tanstack/react-router"
import type { ProjectId } from "@audit/domain/ids"
import { Badge } from "@audit/ui/badge.tsx"
import { EntityActionsButton } from "../components/actions/entity-menu.tsx"
import { ErrorMessage, LoadingRows, PageBody, PageHeader } from "../components/feedback.tsx"
import { projectQuery, projectsQuery } from "../lib/queries.ts"
import { useRealtimeScopes } from "../lib/realtime.ts"
import { useRecordRecent } from "../lib/search.ts"

export const Route = createFileRoute("/_app/p/$key")({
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

  if (projects.isPending) return <LoadingRows />
  if (projects.isError) return <ErrorMessage error={projects.error} />
  if (summary === undefined) return <ProjectNotFound />
  return <ProjectHeader projectId={summary.id} />
}

function ProjectNotFound() {
  return (
    <p role="alert" className="text-sm text-fg-muted">
      <Trans>This project does not exist or you cannot see it.</Trans>
    </p>
  )
}

function ProjectHeader({ projectId }: { readonly projectId: ProjectId }) {
  const { t } = useLingui()
  const { key } = Route.useParams()
  const detail = useQuery(projectQuery(projectId))
  // Only the board bounds its height (columns scroll internally); other project pages grow with
  // their content so <main> scrolls them and its bottom padding clears the mobile tab bar.
  const matchRoute = useMatchRoute()
  const bounded =
    matchRoute({ to: "/p/$key/board", params: { key } }) !== false ||
    matchRoute({ to: "/p/$key/calendar", params: { key } }) !== false

  if (detail.isPending) return <LoadingRows />
  if (detail.isError) return <ErrorMessage error={detail.error} />

  const project = detail.data
  return (
    <PageBody width="fill" className={bounded ? "min-h-0" : ""}>
      <PageHeader
        title={project.name}
        badges={
          <>
            <Badge variant="outline" className="font-mono">
              {project.key}
            </Badge>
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
