import type { ProjectSummary } from "@audit/domain/projects/schema"
import { Badge } from "@audit/kit/badge"
import { Button } from "@audit/kit/button"
import { EmptyState, ErrorState } from "@audit/kit/empty"
import { FilterBar, type ActiveFilters } from "@audit/kit/filter-bar"
import { PageHeader } from "@audit/kit/page"
import { cx, layer, page } from "@audit/kit/recipes.ts"
import { DataTable } from "@audit/kit/table"
import { entityActions } from "@audit/web-core/actions/entity"
import {
  membersQuery,
  projectAccessQuery,
  projectQuery,
  projectsQuery,
  sessionQuery,
} from "@audit/web-core/queries"
import { callApi } from "@audit/web-core/api"
import { Avatar, AvatarGroup } from "@audit/kit/avatar"
import { Skeleton } from "@audit/kit/skeleton"
import type { BoardId } from "@audit/domain/ids"
import Lock from "lucide-solid/icons/lock"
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
                      <span class="inline-flex min-w-0 items-center gap-2">
                        <a
                          href={`/p/${project.key}/board`}
                          class="truncate rounded-sm font-medium text-fg-strong underline-offset-2 hover:underline"
                        >
                          {project.name}
                        </a>
                        <Show when={project.visibility === "restricted"}>
                          <Lock
                            size={14}
                            class="shrink-0 text-fg-subtle"
                            role="img"
                            aria-label={t`Only people added to it`}
                          />
                        </Show>
                        <Show when={project.status !== "active"}>
                          <Badge>{t`Archived`}</Badge>
                        </Show>
                      </span>
                    ),
                  },
                  {
                    id: "open",
                    header: t`Open tasks`,
                    width: "w-28",
                    align: "end",
                    phone: "labelled",
                    cell: (project) => <OpenTasks project={project} />,
                  },
                  {
                    id: "overdue",
                    header: t`Overdue`,
                    width: "w-24",
                    align: "end",
                    phone: "labelled",
                    cell: (project) => <Overdue project={project} />,
                  },
                  {
                    id: "lead",
                    header: t`Lead`,
                    width: "w-44",
                    phone: "hidden",
                    cell: (project) => <Lead project={project} />,
                  },
                  {
                    id: "people",
                    header: t`People`,
                    width: "w-32",
                    phone: "hidden",
                    cell: (project) => <People project={project} />,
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

/** "Today" as the server's date filters read it: the UTC calendar day. */
const today = () => new Date().toISOString().slice(0, 10)

const OpenTasks = (props: { project: ProjectSummary }) => {
  const detail = useQuery(() => ({ ...projectQuery(props.project.id), staleTime: 60_000 }))
  return (
    <span class="tabular-nums">
      <Show when={detail.data} fallback={<Skeleton class="ms-auto h-3 w-6" />}>
        {(found) => found().openTaskCount}
      </Show>
    </span>
  )
}

/** Open tasks past their due date, red when there are any. */
const Overdue = (props: { project: ProjectSummary }) => {
  const boardId = () => props.project.defaultBoardId
  const counts = useQuery(() => ({
    queryKey: ["board", boardId(), "view", "overdue", today()] as const,
    queryFn: () =>
      callApi((api) =>
        api.tasks.board({
          params: { boardId: boardId() as BoardId },
          query: { dueBefore: today(), completed: false, limit: 1 },
        }),
      ),
    enabled: boardId() !== null,
    staleTime: 60_000,
  }))
  const count = () => counts.data?.columns.reduce((sum, column) => sum + column.taskCount, 0)
  return (
    <Show when={count() !== undefined} fallback={<Skeleton class="ms-auto h-3 w-6" />}>
      <span
        class={cx(
          "tabular-nums",
          (count() ?? 0) > 0 ? "font-medium text-danger" : "text-fg-subtle",
        )}
      >
        {count()}
      </span>
    </Show>
  )
}

const Lead = (props: { project: ProjectSummary }) => {
  const detail = useQuery(() => ({ ...projectQuery(props.project.id), staleTime: 60_000 }))
  const members = useQuery(() => membersQuery)
  const name = () =>
    members.data?.find((member) => member.userId === detail.data?.leadUserId)?.displayName
  return (
    <Show when={name()} fallback={<span class="text-fg-subtle">—</span>}>
      {(lead) => (
        <span class="inline-flex min-w-0 items-center gap-2">
          <Avatar name={lead()} size="xs" />
          <span class="truncate">{lead()}</span>
        </span>
      )}
    </Show>
  )
}

/** The people given access to the project by name (teams and roles count for more). */
const People = (props: { project: ProjectSummary }) => {
  const access = useQuery(() => ({ ...projectAccessQuery(props.project.id), staleTime: 60_000 }))
  const people = () =>
    (access.data ?? [])
      .filter((entry) => entry.principalType === "user")
      .map((entry) => ({ name: entry.principalName }))
  return (
    <Show
      when={people().length > 0}
      fallback={
        <span class="text-fg-subtle">
          {props.project.visibility === "workspace" ? t`Everyone` : "—"}
        </span>
      }
    >
      <AvatarGroup people={people()} max={4} size="xs" />
    </Show>
  )
}
