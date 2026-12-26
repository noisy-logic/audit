import { t as tMacro } from "@lingui/core/macro"
import { Plural, Trans, useLingui } from "@lingui/react/macro"
import { useQuery } from "@tanstack/react-query"
import { createFileRoute, Link } from "@tanstack/react-router"
import { Archive, FolderKanban, Plus, SearchX } from "lucide-react"
import { useState } from "react"
import type { ProjectSummary } from "@audit/domain/projects/schema"
import { Badge } from "@audit/ui/badge.tsx"
import { ProjectKey } from "../components/project-key.tsx"
import { Button } from "@audit/ui/button.tsx"
import { Skeleton } from "@audit/ui/skeleton.tsx"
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
import { EntityActionsButton, EntityContextMenu } from "../components/actions/entity-menu.tsx"
import { EmptyState, ErrorMessage, PageBody, PageHeader, Pending } from "../components/feedback.tsx"
import { FilterBar } from "../components/filter-bar.tsx"
import { useSettingsLabels } from "../components/project-settings/options.ts"
import { ProjectCreateDialog } from "../components/project-create-dialog.tsx"
import { projectQuery, projectsQuery } from "@audit/web-core/queries"

interface ProjectsSearch {
  /** `1` opens the new-project dialog. */
  readonly new?: "1"
  /** Text the list is filtered by, matched against name and key. */
  readonly q?: string
  /** `1` lists archived projects too. */
  readonly archived?: "1"
}

export const Route = createFileRoute("/_app/projects/")({
  validateSearch: (search: Record<string, unknown>): ProjectsSearch => ({
    ...(search["new"] === "1" || search["new"] === 1 ? { new: "1" as const } : {}),
    ...(typeof search["q"] === "string" && search["q"].trim() !== ""
      ? { q: search["q"].trim() }
      : {}),
    ...(search["archived"] === "1" || search["archived"] === 1 ? { archived: "1" as const } : {}),
  }),
  staticData: { crumb: () => ({ label: tMacro`Projects` }) },
  component: ProjectsPage,
})

function ProjectsPage() {
  const { t } = useLingui()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const projects = useQuery(projectsQuery)
  const [createOpen, setCreateOpen] = useState(search.new === "1")
  const showArchived = search.archived === "1"
  const text = search.q?.toLowerCase() ?? ""

  const all = (projects.data ?? []).filter((project) => project.status !== "deleted")
  const visible = all
    .filter((project) => showArchived || project.status !== "archived")
    .filter(
      (project) =>
        text === "" ||
        project.name.toLowerCase().includes(text) ||
        project.key.toLowerCase().includes(text),
    )
  const archivedCount = all.filter((project) => project.status === "archived").length

  const body = (() => {
    if (projects.isPending) {
      return (
        <Pending>
          <div aria-busy="true" className="divide-y divide-hairline">
            {Array.from({ length: 5 }, (_, index) => (
              <div key={index} className="flex items-center gap-3 px-3 py-3">
                <Skeleton className="h-5 w-12" />
                <Skeleton className="h-4 flex-1" />
                <Skeleton className="h-4 w-20 max-sm:hidden" />
              </div>
            ))}
          </div>
        </Pending>
      )
    }
    if (projects.isError) {
      return (
        <div className="p-4">
          <ErrorMessage error={projects.error} onRetry={() => void projects.refetch()} />
        </div>
      )
    }
    if (all.length === 0) {
      return (
        <EmptyState
          icon={FolderKanban}
          title={t`No projects yet`}
          description={t`Create a project to start tracking tasks, docs and events together.`}
          action={
            <Button onClick={() => setCreateOpen(true)}>
              <Plus aria-hidden="true" />
              {t`New project`}
            </Button>
          }
        />
      )
    }
    if (visible.length === 0) {
      return (
        <EmptyState
          icon={SearchX}
          title={t`No projects match.`}
          description={
            showArchived
              ? t`Try another name or key.`
              : t`Archived projects are hidden; show them to search those too.`
          }
          action={
            <Button variant="outline" onClick={() => navigate({ search: {}, replace: true })}>
              {t`Clear filters`}
            </Button>
          }
        />
      )
    }
    return <ProjectsTable projects={visible} />
  })()

  return (
    <PageBody width="list">
      <PageHeader
        title={t`Projects`}
        description={t`Every project you can see in this workspace.`}
        actions={
          <Button onClick={() => setCreateOpen(true)}>
            <Plus aria-hidden="true" />
            <Trans>New project</Trans>
          </Button>
        }
      />
      <FilterBar
        label={t`Project filters`}
        search={{
          label: t`Search projects`,
          value: search.q ?? "",
          onChange: (q) =>
            navigate({
              search: (prev) => {
                const { q: _q, ...rest } = prev
                return q === "" ? rest : { ...rest, q }
              },
              replace: true,
            }),
        }}
        filters={[]}
        onClear={() => navigate({ search: {}, replace: true })}
        actions={
          <Button
            variant="outline"
            aria-pressed={showArchived}
            onClick={() =>
              navigate({
                search: (prev) => {
                  const { archived: _archived, ...rest } = prev
                  return showArchived ? rest : { ...rest, archived: "1" as const }
                },
                replace: true,
              })
            }
          >
            <Archive aria-hidden="true" />
            {showArchived ? <Trans>Hide archived</Trans> : <Trans>Show archived</Trans>}
            {archivedCount > 0 && (
              <span className="text-fg-muted tabular-nums">{archivedCount}</span>
            )}
          </Button>
        }
      />
      <TableCard
        footer={
          projects.isSuccess && visible.length > 0 ? (
            <span className="tabular-nums">
              <Plural value={visible.length} one="# project" other="# projects" />
            </span>
          ) : undefined
        }
      >
        {body}
      </TableCard>
      <ProjectCreateDialog
        open={createOpen}
        onOpenChange={(open) => {
          setCreateOpen(open)
          if (!open && search.new === "1") {
            void navigate({ search: ({ new: _new, ...rest }) => rest, replace: true })
          }
        }}
      />
    </PageBody>
  )
}

function ProjectsTable({ projects }: { readonly projects: ReadonlyArray<ProjectSummary> }) {
  const { t } = useLingui()
  return (
    <Table stacked aria-label={t`Projects`}>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead className="w-full">{t`Project`}</TableHead>
          <TableHead>{t`Open tasks`}</TableHead>
          <TableHead className="max-md:hidden">{t`Visibility`}</TableHead>
          <TableHead className="max-md:hidden">{t`Your role`}</TableHead>
          <TableActionsHead label={t`Actions`} />
        </TableRow>
      </TableHeader>
      <TableBody>
        {projects.map((project) => (
          <ProjectRow key={project.id} project={project} />
        ))}
      </TableBody>
    </Table>
  )
}

function ProjectRow({ project }: { readonly project: ProjectSummary }) {
  const { t } = useLingui()
  const labels = useSettingsLabels()
  const detail = useQuery(projectQuery(project.id))
  const archived = project.status === "archived"
  return (
    <EntityContextMenu target={{ kind: "project", project }}>
      <TableRow>
        <TableCell className="whitespace-normal">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <ProjectKey value={project.key} />
            <Link
              to="/p/$key/board"
              params={{ key: project.key }}
              className="min-w-0 rounded-sm font-medium text-fg-strong hover:underline focus-visible:outline-2 focus-visible:outline-focus"
            >
              {project.metadataOnly ? t`Restricted project` : project.name}
            </Link>
            {archived && <Badge variant="secondary">{t`Archived`}</Badge>}
          </div>
        </TableCell>
        <TableCell label={t`Open tasks`} className="text-fg-muted tabular-nums">
          {detail.data === undefined ? (
            <Skeleton className="inline-block h-4 w-8 align-middle" />
          ) : (
            <Plural value={detail.data.openTaskCount} one="# open" other="# open" />
          )}
        </TableCell>
        <TableCell label={t`Visibility`} className="max-md:hidden">
          {labels.visibility[project.visibility]}
        </TableCell>
        <TableCell label={t`Your role`} className="text-fg-muted max-md:hidden">
          {project.myRole === null ? "—" : labels.resourceRole[project.myRole]}
        </TableCell>
        <TableActionsCell>
          <EntityActionsButton
            target={{ kind: "project", project }}
            label={t`Actions for ${project.key}`}
            size="icon-sm"
          />
        </TableActionsCell>
      </TableRow>
    </EntityContextMenu>
  )
}
