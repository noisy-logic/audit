import { t as tMacro } from "@lingui/core/macro"
import { Plural, Trans, useLingui } from "@lingui/react/macro"
import { useQuery } from "@tanstack/react-query"
import { createFileRoute, Link } from "@tanstack/react-router"
import { Schema } from "effect"
import type { ProjectSummary } from "@audit/domain/projects/schema"
import { Badge } from "@audit/ui/badge.tsx"
import { Button } from "@audit/ui/button.tsx"
import {
  Table,
  TableActionsCell,
  TableActionsHead,
  TableBody,
  TableCard,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@audit/ui/table.tsx"
import { Archive, FolderKanban, Globe, Lock, Trash2 } from "lucide-react"
import { EntityActionsButton, EntityContextMenu } from "../components/actions/entity-menu.tsx"
import { EmptyState, ErrorMessage, PageHeader } from "../components/feedback.tsx"
import { FilterBar, FilterOptions } from "../components/filter-bar.tsx"
import {
  applySearchPatch,
  StatusBadge,
  TableSkeleton,
  type SearchPatch,
} from "../components/settings/parts.tsx"
import { adminProjectsQuery } from "../lib/queries.ts"

const STATUSES = ["active", "archived", "deleted"] as const
const VISIBILITIES = ["workspace", "restricted"] as const

const ProjectsSearch = Schema.Struct({
  q: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(Schema.Literals(STATUSES)),
  visibility: Schema.optionalKey(Schema.Literals(VISIBILITIES)),
})
type ProjectsSearch = typeof ProjectsSearch.Type

export const Route = createFileRoute("/_app/admin/projects")({
  validateSearch: Schema.toStandardSchemaV1(ProjectsSearch),
  staticData: { crumb: () => ({ label: tMacro`Projects` }) },
  component: AdminProjectsPage,
})

function AdminProjectsPage() {
  const { t } = useLingui()
  const projects = useQuery(adminProjectsQuery)
  const search = Route.useSearch()
  const navigate = Route.useNavigate()

  const patch = (next: SearchPatch<ProjectsSearch>) =>
    void navigate({ search: (previous) => applySearchPatch(previous, next), replace: true })
  const clear = () => patch({ q: undefined, status: undefined, visibility: undefined })

  const statusLabel = { active: t`Active`, archived: t`Archived`, deleted: t`Deleted` } as const
  const visibilityLabel = { workspace: t`Workspace`, restricted: t`Restricted` } as const

  const all = projects.data ?? []
  const text = search.q?.toLocaleLowerCase()
  const shown = all.filter(
    (project) =>
      (search.status === undefined || project.status === search.status) &&
      (search.visibility === undefined || project.visibility === search.visibility) &&
      (text === undefined ||
        project.key.toLocaleLowerCase().includes(text) ||
        project.name.toLocaleLowerCase().includes(text)),
  )

  return (
    <>
      <PageHeader
        title={t`Projects`}
        description={t`Every project in the workspace, including archived and deleted ones. Restricted projects show metadata only; deleted projects appear only here.`}
      />
      <FilterBar
        label={t`Project filters`}
        search={{
          label: t`Search by key or name`,
          value: search.q ?? "",
          onChange: (value) => patch({ q: value === "" ? undefined : value }),
        }}
        filters={[
          {
            id: "status",
            label: t`Status`,
            value: search.status === undefined ? undefined : statusLabel[search.status],
            onClear: () => patch({ status: undefined }),
            editor: (close) => (
              <FilterOptions
                label={t`Status`}
                options={STATUSES.map((status) => ({ value: status, label: statusLabel[status] }))}
                value={search.status}
                onPick={(value) => {
                  patch({ status: STATUSES.find((status) => status === value) })
                  close()
                }}
              />
            ),
          },
          {
            id: "visibility",
            label: t`Visibility`,
            value: search.visibility === undefined ? undefined : visibilityLabel[search.visibility],
            onClear: () => patch({ visibility: undefined }),
            editor: (close) => (
              <FilterOptions
                label={t`Visibility`}
                options={VISIBILITIES.map((visibility) => ({
                  value: visibility,
                  label: visibilityLabel[visibility],
                }))}
                value={search.visibility}
                onPick={(value) => {
                  patch({ visibility: VISIBILITIES.find((visibility) => visibility === value) })
                  close()
                }}
              />
            ),
          },
        ]}
        onClear={clear}
      />
      {projects.isError ? (
        <ErrorMessage error={projects.error} onRetry={() => void projects.refetch()} />
      ) : projects.data !== undefined && all.length === 0 ? (
        <EmptyState
          icon={FolderKanban}
          title={t`No projects yet`}
          description={t`Projects people create appear here, with their status and who can see them.`}
          action={
            <Button render={<Link to="/projects" />}>
              <Trans>Go to projects</Trans>
            </Button>
          }
        />
      ) : (
        <TableCard
          footer={
            projects.data === undefined ? undefined : (
              <span>
                {shown.length === all.length ? (
                  <Plural value={all.length} one="# project" other="# projects" />
                ) : (
                  <Trans>
                    {shown.length} of{" "}
                    <Plural value={all.length} one="# project" other="# projects" />
                  </Trans>
                )}
              </span>
            )
          }
        >
          {projects.isPending ? (
            <TableSkeleton label={t`Loading projects`} />
          ) : shown.length === 0 ? (
            <div className="p-4">
              <EmptyState
                icon={FolderKanban}
                title={t`No projects match these filters`}
                action={
                  <Button variant="outline" onClick={clear}>
                    <Trans>Clear filters</Trans>
                  </Button>
                }
              />
            </div>
          ) : (
            <Table stacked>
              <TableHeader>
                <TableRow>
                  <TableHead>
                    <Trans>Project</Trans>
                  </TableHead>
                  <TableHead>
                    <Trans>Status</Trans>
                  </TableHead>
                  <TableHead>
                    <Trans>Visibility</Trans>
                  </TableHead>
                  <TableActionsHead label={t`Actions`} />
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.map((project) => (
                  <ProjectRow
                    key={project.id}
                    project={project}
                    statusLabel={statusLabel[project.status]}
                    visibilityLabel={visibilityLabel[project.visibility]}
                  />
                ))}
              </TableBody>
            </Table>
          )}
        </TableCard>
      )}
    </>
  )
}

function ProjectRow({
  project,
  statusLabel,
  visibilityLabel,
}: {
  readonly project: ProjectSummary
  readonly statusLabel: string
  readonly visibilityLabel: string
}) {
  const { t } = useLingui()
  // Only projects the admin can open get a link; restricted ones stay metadata.
  const openable = project.status !== "deleted" && !project.metadataOnly
  const restricted = project.visibility === "restricted"
  const name = project.name || t`Restricted project`
  return (
    <EntityContextMenu target={{ kind: "project", project }}>
      <TableRow className={project.status === "active" ? undefined : "text-fg-muted"}>
        <TableCell label={t`Project`} className="max-w-96">
          <div className="flex min-w-0 items-center gap-2">
            <span className="shrink-0 rounded bg-recessed px-1.5 font-mono text-xs text-fg">
              {project.key}
            </span>
            {openable ? (
              <Link
                to="/p/$key/board"
                params={{ key: project.key }}
                className="min-w-0 truncate font-medium text-fg underline-offset-4 hover:underline"
              >
                {name}
              </Link>
            ) : (
              <span className="min-w-0 truncate font-medium">{name}</span>
            )}
          </div>
        </TableCell>
        <TableCell label={t`Status`}>
          {project.status === "active" ? (
            <StatusBadge tone="success">{statusLabel}</StatusBadge>
          ) : project.status === "archived" ? (
            <StatusBadge tone="neutral" icon={Archive}>
              {statusLabel}
            </StatusBadge>
          ) : (
            <StatusBadge tone="danger" icon={Trash2}>
              {statusLabel}
            </StatusBadge>
          )}
        </TableCell>
        <TableCell label={t`Visibility`}>
          <span className="inline-flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1">
              {restricted ? (
                <Lock aria-hidden="true" className="size-3.5 text-fg-muted" />
              ) : (
                <Globe aria-hidden="true" className="size-3.5 text-fg-muted" />
              )}
              {visibilityLabel}
            </span>
            {project.metadataOnly && (
              <Badge variant="outline">
                <Trans>Metadata only</Trans>
              </Badge>
            )}
          </span>
        </TableCell>
        <TableActionsCell>
          <EntityActionsButton
            target={{ kind: "project", project }}
            label={t`Actions for project ${project.key}`}
          />
        </TableActionsCell>
      </TableRow>
    </EntityContextMenu>
  )
}
