import type { ProjectSummary } from "@audit/domain/projects/schema"
import { Badge } from "@audit/kit/badge"
import { Button, IconButton } from "@audit/kit/button"
import { EmptyState, ErrorState } from "@audit/kit/empty"
import { FilterBar, type ActiveFilters } from "@audit/kit/filter-bar"
import { PageHeader } from "@audit/kit/page"
import { cx, layer, page } from "@audit/kit/recipes.ts"
import { DataTable } from "@audit/kit/table"
import { entityActions } from "@audit/web-core/actions/entity"
import {
  membersQuery,
  projectAccessQuery,
  projectsQuery,
  sessionQuery,
} from "@audit/web-core/queries"
import { AvatarGroup } from "@audit/kit/avatar"
import { formatDateTime, relativeTime } from "@audit/web-core/time"
import Users from "lucide-solid/icons/users"
import Lock from "lucide-solid/icons/lock"
import { pinnedProjects, setPinned } from "@audit/web-core/sidebar"
import { sharesName } from "@audit/web-core/projects/names"
import { plural, t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import { useNavigate, useRouter } from "@tanstack/solid-router"
import FolderKanban from "lucide-solid/icons/folder-kanban"
import Pin from "lucide-solid/icons/pin"
import PinOff from "lucide-solid/icons/pin-off"
import Plus from "lucide-solid/icons/plus"
import { createMemo, createSignal, Show, Suspense } from "solid-js"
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
  const members = useQuery(() => membersQuery)
  const session = useQuery(() => ({ ...sessionQuery, enabled: false }))
  const pinned = fromStore(pinnedProjects)
  const [search, setSearch] = createSignal("")
  const [filters, setFilters] = createSignal<ActiveFilters>({ status: ["active"] })
  const canCreate = () => session.data?.permissions.workspace.includes("projects.create") === true

  usePageTitle(() => t`Projects`)
  // On phones the top bar names the page and holds "+", as on the board; the heading is read.
  useTopBar({
    actions: () => (
      <Show when={canCreate()}>
        <IconButton
          class="md:hidden"
          variant="primary"
          label={t`New project`}
          icon={Plus}
          tooltip={false}
          onClick={() => props.onCreatingChange(true)}
        />
      </Show>
    ),
    phone: { title: t`Projects` },
  })

  const visible = () => (projects.data ?? []).filter((project) => !project.metadataOnly)
  const shared = createMemo(() => sharesName(visible()))
  const rows = createMemo(() => {
    const words = search().trim().toLowerCase()
    const statuses = filters()["status"] ?? []
    return visible().filter(
      (project) =>
        (statuses.length === 0 || statuses.includes(project.status)) &&
        (words === "" ||
          project.name!.toLowerCase().includes(words) ||
          project.slug!.includes(words)),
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
        (action) => action.href === undefined || hasScreen(router, action.href),
      ),
    ]
  }

  return (
    <div class={cx(page.frame, page.directory, "flex flex-col gap-6")}>
      <PageHeader
        title={t`Projects`}
        phoneTitle={false}
        // The projects listed, as the line beside the filters counts them.
        count={projects.isPending ? undefined : rows().length}
        actions={
          <Show when={canCreate()}>
            <Button
              class="max-md:hidden"
              variant="primary"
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
                size="base"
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
                    {/* Only while the search or a filter narrows the list: out of how many. */}
                    {rows().length < visible().length
                      ? t`Showing ${rows().length} of ${visible().length}`
                      : ""}
                  </span>
                }
              />
            </div>
            <div class={layer.panel}>
              <DataTable
                label={t`Projects`}
                rows={projects.isPending ? undefined : rows()}
                rowId={(project) => project.id}
                rowLabel={(project) =>
                  shared()(project) ? `${project.name!} /p/${project.slug!}` : project.name!
                }
                phone="stack"
                columns={[
                  {
                    id: "name",
                    header: t`Name`,
                    cell: (project) => (
                      <span class="flex min-w-0 items-center gap-2">
                        <a
                          href={`/p/${project.slug!}/board`}
                          class="truncate rounded-sm font-medium text-fg-strong underline-offset-2 hover:underline"
                          title={project.name!}
                          dir="auto"
                        >
                          {project.name}
                        </a>
                        <Show when={shared()(project)}>
                          <bdi class="shrink-0 text-sm text-fg-subtle">/p/{project.slug}</bdi>
                        </Show>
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
                    cell: (project) => (
                      <span class="tabular-nums">{project.activity?.openTaskCount ?? "—"}</span>
                    ),
                  },
                  {
                    id: "overdue",
                    header: t({ context: "overdue tasks", message: "Overdue" }),
                    width: "w-24",
                    align: "end",
                    phone: "labelled",
                    cell: (project) => {
                      const count = project.activity?.overdueTaskCount ?? 0
                      return (
                        <span
                          class={cx(
                            "tabular-nums",
                            count > 0 ? "font-medium text-danger" : "text-fg-subtle",
                          )}
                        >
                          {count}
                        </span>
                      )
                    },
                  },
                  {
                    id: "lead",
                    header: t`Lead`,
                    width: "w-44",
                    phone: "hidden",
                    from: "xl",
                    cell: (project) => <Lead project={project} members={members.data ?? []} />,
                  },
                  {
                    id: "people",
                    header: t`People`,
                    width: "w-32",
                    phone: "hidden",
                    from: "xl",
                    cell: (project) => <People project={project} members={members.data ?? []} />,
                  },
                  {
                    id: "activity",
                    header: t`Last activity`,
                    width: "w-32",
                    phone: "hidden",
                    cell: (project) => (
                      <Show
                        when={project.activity}
                        fallback={<span class="text-fg-subtle">—</span>}
                      >
                        {(activity) => (
                          <time
                            class="text-fg-subtle"
                            datetime={activity().lastActivityAt.toISOString()}
                            title={formatDateTime(activity().lastActivityAt)}
                          >
                            {relativeTime(activity().lastActivityAt, new Date(), "short")}
                          </time>
                        )}
                      </Show>
                    ),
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
          void navigate({ to: "/p/$slug/board", params: { slug: project.slug! } })
        }
      />
    </div>
  )
}

type Member = { readonly userId: string; readonly displayName: string }

const Lead = (props: { project: ProjectSummary; members: ReadonlyArray<Member> }) => {
  const name = () =>
    props.members.find((member) => member.userId === props.project.leadUserId)?.displayName
  return (
    <Show when={name()} fallback={<span class="text-fg-subtle">—</span>}>
      {(lead) => (
        <span class="inline-flex min-w-0 items-center gap-2">
          <AvatarGroup people={[{ name: lead() }]} size="xs" decorative />
          <span class="truncate">{lead()}</span>
        </span>
      )}
    </Show>
  )
}

/**
 * Who works on the project besides its lead: a project open to the workspace counts its members;
 * a restricted one shows the people added to it, four faces and then a number.
 */
/** Solid Query suspends while the access list first loads: only this cell waits for it. */
const People = (props: { project: ProjectSummary; members: ReadonlyArray<Member> }) => (
  <Suspense fallback={<span class="text-fg-subtle">—</span>}>
    <PeopleNow project={props.project} members={props.members} />
  </Suspense>
)

const PeopleNow = (props: { project: ProjectSummary; members: ReadonlyArray<Member> }) => {
  const restricted = () => props.project.visibility === "restricted"
  const access = useQuery(() => ({
    ...projectAccessQuery(props.project.id),
    enabled: restricted() && !props.project.metadataOnly,
    staleTime: 60_000,
  }))
  const people = () =>
    (access.data ?? [])
      .filter(
        (entry) => entry.principalType === "user" && entry.principalId !== props.project.leadUserId,
      )
      .map((entry) => ({ name: entry.principalName }))
  return (
    <Show
      when={restricted()}
      fallback={
        // The row's baseline is the text's: the icon is centred beside it and takes no part in it.
        <span class="inline-flex items-baseline gap-1.5 whitespace-nowrap text-fg-subtle tabular-nums">
          <Users size={14} aria-hidden="true" class="self-center" />
          <span>{plural(props.members.length, { one: "# member", other: "# members" })}</span>
        </span>
      }
    >
      <Show when={people().length > 0} fallback={<span class="text-fg-subtle">—</span>}>
        <AvatarGroup people={people()} max={4} size="xs" />
      </Show>
    </Show>
  )
}
