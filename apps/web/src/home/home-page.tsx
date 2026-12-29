import type { Me } from "@audit/domain/identity/schema"
import type { SearchHit } from "@audit/domain/search/schema"
import type { Icon } from "@audit/kit/button"
import { ErrorState } from "@audit/kit/empty"
import { PageHeader } from "@audit/kit/page"
import { cx, link, page } from "@audit/kit/recipes.ts"
import { SkeletonText } from "@audit/kit/skeleton"
import { workspaceLayoutOf } from "@audit/web-core/docs/workspace-layout"
import { docHref } from "@audit/web-core/entity-links"
import {
  dueTasks,
  homeProjects,
  homeTasksQuery,
  unreadByProject,
  waitingForYou,
} from "@audit/web-core/home"
import { i18n } from "@audit/web-core/i18n"
import { inboxHref } from "@audit/web-core/inbox"
import { setNotificationsRead } from "@audit/web-core/inbox-actions"
import { membersQuery, notificationsQuery, projectsQuery } from "@audit/web-core/queries"
import { quickFindQuery } from "@audit/web-core/search"
import { pinnedProjects } from "@audit/web-core/sidebar"
import { listRows } from "@audit/web-core/tasks/mine"
import { plural, t } from "@lingui/core/macro"
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/solid-query"
import { useRouter } from "@tanstack/solid-router"
import CircleCheck from "lucide-solid/icons/circle-check"
import FileText from "lucide-solid/icons/file-text"
import FolderKanban from "lucide-solid/icons/folder-kanban"
import { createMemo, For, Show } from "solid-js"
import { ComponentSections } from "../components/places.tsx"
import { fromStore } from "../lib/reactive.ts"
import { hasScreen } from "../shell/nav.ts"
import { usePageTitle } from "../shell/page-title.ts"
import { useTopBar } from "../shell/top-bar.tsx"
import { FirstSteps } from "./first-steps.tsx"
import { PlainRow, ProjectRow, TaskRow, WaitingRow } from "./home-rows.tsx"
import { Quiet, Section } from "./home-section.tsx"

/** Rows a section shows before it points to the page with all of them. */
const ROWS = 6

const moreDue = (count: number) =>
  plural(count, { one: "# more due this week", other: "# more due this week" })

/**
 * Home: what matters to the person now, at a glance. Their tasks that are late or due this week,
 * what waits for them in the inbox, the projects they star and the ones that changed last, what
 * they opened lately, and what installed components add. Few headings, rows and quiet numbers. An
 * empty workspace shows three first steps instead.
 */
export const HomePage = (props: { me: () => Me }) => {
  const queryClient = useQueryClient()
  const router = useRouter()
  const tasks = useInfiniteQuery(() => homeTasksQuery(props.me().userId))
  const inbox = useQuery(() => notificationsQuery(false))
  const projects = useQuery(() => projectsQuery)
  const members = useQuery(() => membersQuery)
  const recents = useQuery(() => quickFindQuery(""))
  const pinned = fromStore(pinnedProjects)
  const layout = fromStore(workspaceLayoutOf(props.me().userId))

  usePageTitle(() => t`Home`)
  // On phones the bar names the page; the greeting under it is the page's own heading.
  useTopBar({ phone: { title: t`Home` } })

  const allTasks = createMemo(() => listRows(tasks.data))
  const due = createMemo(() => dueTasks(allTasks()))
  const dueRows = createMemo(() => [...due().overdue, ...due().today, ...due().soon])
  const openCount = () => tasks.data?.pages[0]?.total ?? 0
  const waiting = createMemo(() => waitingForYou(inbox.data ?? []))
  const unreadIn = createMemo(() => unreadByProject(inbox.data ?? []))
  const ordered = createMemo(() => homeProjects(projects.data ?? [], pinned()))
  const pinnedRows = () => ordered().filter((project) => pinned().includes(project.id))
  const others = () => ordered().filter((project) => !pinned().includes(project.id))
  const bookmarks = () =>
    layout().bookmarks.filter((doc) => hasScreen(router, docHref(doc.id, doc.projectSlug)))
  const recent = () => (recents.data ?? []).filter((hit) => hasScreen(router, hit.url))
  const names = createMemo(
    () => new Map((members.data ?? []).map((member) => [member.userId, member.displayName])),
  )
  const projectNames = createMemo(
    () => new Map((projects.data ?? []).map((project) => [project.id as string, project.name])),
  )
  const projectName = (id: string) => projectNames().get(id) ?? undefined

  /** Nothing here yet: no project to see, nothing assigned, nothing in the inbox. */
  const empty = () =>
    !projects.isPending &&
    !tasks.isPending &&
    !inbox.isPending &&
    ordered().length === 0 &&
    allTasks().length === 0 &&
    (inbox.data ?? []).length === 0

  const greeting = () => {
    const hour = new Date().getHours()
    // The first name: a greeting, not a form. A long full name would take the page's top.
    const name = props.me().displayName.trim().split(/\s+/)[0] ?? ""
    return hour < 12
      ? t`Good morning, ${name}`
      : hour < 18
        ? t`Good afternoon, ${name}`
        : t`Good evening, ${name}`
  }
  const today = () =>
    new Intl.DateTimeFormat(i18n.locale, { weekday: "long", day: "numeric", month: "long" }).format(
      new Date(),
    )

  return (
    <div class={cx(page.frame, page.directory, "flex flex-col gap-8")}>
      <PageHeader
        title={greeting()}
        description={
          <>
            {today()} · <bdi>{props.me().workspace.name}</bdi>
          </>
        }
      />

      <Show when={!empty()} fallback={<FirstSteps me={props.me()} />}>
        {/* Two columns only where each keeps a title readable beside its numbers. */}
        <div class="grid gap-x-12 gap-y-8 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <div class="flex min-w-0 flex-col gap-8">
            <Section
              title={t`Your tasks`}
              count={
                openCount() > 0
                  ? plural(openCount(), { one: "# open", other: "# open" })
                  : undefined
              }
              countLabel={plural(openCount(), { one: "# open task", other: "# open tasks" })}
              more={
                hasScreen(router, "/my-tasks")
                  ? { href: "/my-tasks", label: t`My tasks` }
                  : undefined
              }
            >
              <Show
                when={!tasks.isError}
                fallback={
                  <ErrorState
                    title={t`Your tasks could not load`}
                    onRetry={() => void tasks.refetch()}
                  />
                }
              >
                <Show when={!tasks.isPending} fallback={<SkeletonText lines={3} />}>
                  <Show
                    when={dueRows().length > 0}
                    fallback={
                      <Quiet>
                        {due().later > 0
                          ? t`Nothing due this week.`
                          : t`Nothing assigned to you is open.`}
                      </Quiet>
                    }
                  >
                    <ul aria-label={t`Due soon`}>
                      <For each={dueRows().slice(0, ROWS + 2)}>
                        {(task) => <TaskRow task={task} project={projectName(task.projectId)} />}
                      </For>
                    </ul>
                    <Show when={dueRows().length > ROWS + 2}>
                      <Quiet>
                        <Show
                          when={hasScreen(router, "/my-tasks")}
                          fallback={moreDue(dueRows().length - ROWS - 2)}
                        >
                          {/* My tasks with the same window: late or due within the week. */}
                          <a href="/my-tasks?due=soon" class={link}>
                            {moreDue(dueRows().length - ROWS - 2)}
                          </a>
                        </Show>
                      </Quiet>
                    </Show>
                  </Show>
                </Show>
              </Show>
            </Section>

            <Section
              title={t`Waiting for you`}
              count={waiting().length > 0 ? waiting().length : undefined}
              countLabel={plural(waiting().length, {
                one: "# unread item",
                other: "# unread items",
              })}
              more={{ href: "/inbox", label: t`Inbox` }}
            >
              <Show when={!inbox.isPending} fallback={<SkeletonText lines={3} />}>
                <Show
                  when={waiting().length > 0}
                  fallback={<Quiet>{t`No mentions or replies waiting`}</Quiet>}
                >
                  <ul aria-label={t`Waiting for you`}>
                    <For each={waiting().slice(0, ROWS)}>
                      {(group) => (
                        <WaitingRow
                          group={group}
                          actor={
                            group.latest.actorId === null
                              ? undefined
                              : names().get(group.latest.actorId)
                          }
                          href={(() => {
                            const href = inboxHref(group.latest)
                            return href !== null && hasScreen(router, href) ? href : "/inbox"
                          })()}
                          onOpen={() =>
                            void setNotificationsRead(queryClient, group.items, true).catch(
                              () => {},
                            )
                          }
                        />
                      )}
                    </For>
                  </ul>
                </Show>
              </Show>
            </Section>

            <ComponentSections
              on="home"
              id={props.me().userId}
              projectId={null}
              frame={(section) => (
                <Section title={section.title} more={section.more}>
                  {section.children}
                </Section>
              )}
            />
          </div>

          <div class="flex min-w-0 flex-col gap-8">
            <Show when={pinnedRows().length > 0 || bookmarks().length > 0}>
              <Section title={t`Pinned`}>
                <ul aria-label={t`Pinned`}>
                  <For each={pinnedRows()}>
                    {(project) => (
                      <ProjectRow
                        project={project}
                        unread={unreadIn().get(project.id) ?? 0}
                        pinned
                      />
                    )}
                  </For>
                  <For each={bookmarks()}>
                    {(doc) => (
                      <PlainRow
                        icon={FileText}
                        href={docHref(doc.id, doc.projectSlug)}
                        label={doc.title}
                      />
                    )}
                  </For>
                </ul>
              </Section>
            </Show>

            <Section title={t`Projects`} more={{ href: "/projects", label: t`All projects` }}>
              <Show when={!projects.isPending} fallback={<SkeletonText lines={3} />}>
                <Show
                  when={others().length > 0}
                  fallback={<Quiet>{t`Every project you see is pinned.`}</Quiet>}
                >
                  <ul aria-label={t`Projects`}>
                    <For each={others().slice(0, ROWS)}>
                      {(project) => (
                        <ProjectRow project={project} unread={unreadIn().get(project.id) ?? 0} />
                      )}
                    </For>
                  </ul>
                </Show>
              </Show>
            </Section>

            <Show when={recent().length > 0}>
              <Section title={t`Recently opened`}>
                <ul aria-label={t`Recently opened`}>
                  <For each={recent().slice(0, ROWS)}>
                    {(hit) => (
                      <PlainRow
                        icon={hitIcon(hit)}
                        href={hit.url}
                        label={hit.title}
                        hint={hit.projectId === null ? undefined : projectName(hit.projectId)}
                      />
                    )}
                  </For>
                </ul>
              </Section>
            </Show>
          </div>
        </div>
      </Show>
    </div>
  )
}

const hitIcon = (hit: SearchHit): Icon =>
  hit.type === "task" ? CircleCheck : hit.type === "project" ? FolderKanban : FileText
