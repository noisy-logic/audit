import type { ProjectSummary } from "@audit/domain/projects/schema"
import { Badge } from "@audit/kit/badge"
import { Button } from "@audit/kit/button"
import { EmptyState, ErrorState } from "@audit/kit/empty"
import { FilterBar, type ActiveFilters } from "@audit/kit/filter-bar"
import { PageHeader } from "@audit/kit/page"
import { cx, layer, page } from "@audit/kit/recipes.ts"
import { DataTable } from "@audit/kit/table"
import { entityActions } from "@audit/web-core/actions/entity"
import { projectsQuery, sessionQuery } from "@audit/web-core/queries"
import { pinnedProjects, setPinned } from "@audit/web-core/sidebar"
import { t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import { useNavigate, useRouter } from "@tanstack/solid-router"
import FolderKanban from "lucide-solid/icons/folder-kanban"
import Pin from "lucide-solid/icons/pin"
import PinOff from "lucide-solid/icons/pin-off"
import Plus from "lucide-solid/icons/plus"
import { createMemo, createSignal, Show } from "solid-js"
import { actionEntries } from "../actions/entity-menu.tsx"
import { fromStore } from "../lib/reactive.ts"
import { hasScreen } from "../shell/nav.ts"
import { usePageTitle } from "../shell/page-title.ts"
import { useTopBar } from "../shell/top-bar.tsx"
import { NewProjectDialog } from "./new-project-dialog.tsx"

const roleNames = () => ({
  viewer: t`Viewer`,
  commenter: t`Commenter`,
  editor: t`Editor`,
  manager: t`Manager`,
})

/**
 * Projects, as a directory: every project the person can see, searchable and filterable by status,
 * with "New project" at the top. A row opens the project's board; its menu has the project's
 * actions (pin, archive, delete).
 */
export const ProjectsPage = (props: {
  creating: boolean
  onCreatingChange: (open: boolean) => void
}) => {
  const queryClient = useQueryClient()
  const router = useRouter()
  const navigate = useNavigate()
  const projects = useQuery(() => projectsQuery)
  const session = useQuery(() => ({ ...sessionQuery, enabled: false }))
  const pinned = fromStore(pinnedProjects)
  const [search, setSearch] = createSignal("")
  const [filters, setFilters] = createSignal<ActiveFilters>({ status: ["active"] })
  const canCreate = () => session.data?.permissions.workspace.includes("projects.create") === true

  usePageTitle(() => t`Projects`)
  useTopBar({ phone: { title: t`Projects` } })

  const visible = () => (projects.data ?? []).filter((project) => !project.metadataOnly)
  const rows = createMemo(() => {
    const words = search().trim().toLowerCase()
    const statuses = filters()["status"] ?? []
    return visible().filter(
      (project) =>
        (statuses.length === 0 || statuses.includes(project.status)) &&
        (words === "" ||
          project.name.toLowerCase().includes(words) ||
          project.key.toLowerCase().includes(words)),
    )
  })

  const menu = (project: ProjectSummary) => {
    const isPinned = pinned().includes(project.id)
    return [
      {
        label: isPinned ? t`Unpin from the sidebar` : t`Pin to the sidebar`,
        icon: isPinned ? PinOff : Pin,
        onSelect: () => setPinned(project.id, !isPinned),
      },
      { type: "separator" as const },
      ...actionEntries(
        entityActions(
          { queryClient, navigate: (href) => void navigate({ href }) },
          { kind: "project", project },
          { me: session.data ?? undefined },
        ),
        // A project's views this interface has no page for yet stay out of the menu.
        (action) =>
          !["board", "list", "docs", "calendar", "settings"].includes(action.id) ||
          hasScreen(router, `/p/${project.key}/${action.id}`),
      ),
    ]
  }

  return (
    <div class={cx(page.frame, page.directory, "flex flex-col gap-6")}>
      <PageHeader
        title={t`Projects`}
        description={t`Every project you can see, with its board of tasks.`}
        actions={
          <Show when={canCreate()}>
            <Button
              variant="primary"
              size="lg"
              icon={Plus}
              collapse
              onClick={() => props.onCreatingChange(true)}
            >
              {t`New project`}
            </Button>
          </Show>
        }
      />
      <Show
        when={!projects.isError}
        fallback={
          <ErrorState
            title={t`The projects could not load`}
            description={t`Check your connection and try again.`}
            onRetry={() => void projects.refetch()}
          />
        }
      >
        <Show
          when={projects.isPending || visible().length > 0}
          fallback={
            <EmptyState
              icon={FolderKanban}
              title={t`No projects yet`}
              description={t`Create a project to plan its work on a board.`}
              actions={
                <Show when={canCreate()}>
                  <Button
                    variant="primary"
                    icon={Plus}
                    onClick={() => props.onCreatingChange(true)}
                  >
                    {t`New project`}
                  </Button>
                </Show>
              }
            />
          }
        >
          <section class={layer.tray} aria-label={t`Projects`}>
            <div class="px-3 py-2.5">
              <FilterBar
                search={search()}
                onSearchChange={setSearch}
                searchLabel={t`Search projects`}
                filters={[
                  {
                    id: "status",
                    label: t`Status`,
                    options: [
                      { value: "active", label: t`Active` },
                      { value: "archived", label: t`Archived` },
                    ],
                  },
                ]}
                active={filters()}
                onActiveChange={setFilters}
                end={
                  <span class="text-xs text-fg-subtle tabular-nums" aria-live="polite">
                    {t`Showing ${rows().length} of ${visible().length}`}
                  </span>
                }
              />
            </div>
            <div class={layer.panel}>
              <DataTable
                label={t`Projects`}
                rows={projects.isPending ? undefined : rows()}
                rowId={(project) => project.id}
                rowLabel={(project) => project.name}
                phone="stack"
                columns={[
                  {
                    id: "key",
                    header: t`Key`,
                    kind: "key",
                    cell: (project) => project.key,
                  },
                  {
                    id: "name",
                    header: t`Name`,
                    cell: (project) => (
                      <a
                        href={`/p/${project.key}/board`}
                        class="rounded-sm font-medium text-fg-strong underline-offset-2 hover:underline"
                      >
                        {project.name}
                      </a>
                    ),
                  },
                  {
                    id: "status",
                    header: t`Status`,
                    width: "w-32",
                    cell: (project) => (
                      <Badge tone={project.status === "active" ? "success" : "neutral"} dot>
                        {project.status === "active" ? t`Active` : t`Archived`}
                      </Badge>
                    ),
                  },
                  {
                    id: "access",
                    header: t`Who can see it`,
                    width: "w-48",
                    phone: "hidden",
                    cell: (project) =>
                      project.visibility === "workspace" ? t`Everyone` : t`People added`,
                  },
                  {
                    id: "role",
                    header: t`Your role`,
                    width: "w-32",
                    phone: "labelled",
                    cell: (project) =>
                      project.myRole === null ? t`None` : roleNames()[project.myRole],
                  },
                ]}
                rowMenu={menu}
                empty={
                  <p class="px-3 py-8 text-center text-base text-fg-subtle">
                    {t`No projects match these filters.`}
                  </p>
                }
              />
            </div>
          </section>
        </Show>
      </Show>
      <NewProjectDialog
        open={props.creating}
        onOpenChange={props.onCreatingChange}
        onCreated={(project) =>
          void navigate({ to: "/p/$key/board", params: { key: project.key } })
        }
      />
    </div>
  )
}
