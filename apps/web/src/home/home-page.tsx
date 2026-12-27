import type { Me } from "@audit/domain/identity/schema"
import type { ProjectSummary } from "@audit/domain/projects/schema"
import type { SearchHit } from "@audit/domain/search/schema"
import type { TaskCard } from "@audit/domain/tasks/schema"
import { holds } from "@audit/web-core/admin"
import type { Icon } from "@audit/kit/button"
import { ErrorState } from "@audit/kit/empty"
import { cx, link, page } from "@audit/kit/recipes.ts"
import { SkeletonText } from "@audit/kit/skeleton"
import { workspaceLayoutOf } from "@audit/web-core/docs/workspace-layout"
import { docHref, taskName, taskPageHref } from "@audit/web-core/entity-links"
import { formatDateTime, formatShortDay } from "@audit/web-core/format"
import {
  dueTasks,
  homeProjects,
  homeTasksQuery,
  unreadByProject,
  waitingForYou,
} from "@audit/web-core/home"
import { i18n } from "@audit/web-core/i18n"
import { type InboxGroup, inboxHref, relativeTime } from "@audit/web-core/inbox"
import { setNotificationsRead } from "@audit/web-core/inbox-actions"
import { membersQuery, notificationsQuery, projectsQuery } from "@audit/web-core/queries"
import { quickFindQuery } from "@audit/web-core/search"
import { pinnedProjects } from "@audit/web-core/sidebar"
import { listRows } from "@audit/web-core/tasks/mine"
import { plural, t } from "@lingui/core/macro"
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/solid-query"
import { useRouter } from "@tanstack/solid-router"
import ChevronRight from "lucide-solid/icons/chevron-right"
import CircleCheck from "lucide-solid/icons/circle-check"
import FileText from "lucide-solid/icons/file-text"
import FolderKanban from "lucide-solid/icons/folder-kanban"
import FolderPlus from "lucide-solid/icons/folder-plus"
import Pin from "lucide-solid/icons/pin"
import UserPlus from "lucide-solid/icons/user-plus"
import UserRound from "lucide-solid/icons/user-round"
import { createMemo, For, type JSX, Show } from "solid-js"
import { ComponentSections } from "../components/places.tsx"
import { kindIcon, kindLabel, notificationTitle } from "../inbox/kind.ts"
import { fromStore } from "../lib/reactive.ts"
import { hasScreen } from "../shell/nav.ts"
import { usePageTitle } from "../shell/page-title.ts"

/** Rows a section shows before it points to the page with all of them. */
const ROWS = 6

const rowClass =
  "flex min-h-11 items-center gap-3 border-b border-hairline py-2 last:border-b-0 text-base"
const rowLink =
  "min-w-0 truncate rounded-sm text-fg-strong underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"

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
  const projectName = (id: string) =>
    (projects.data ?? []).find((project) => project.id === id)?.name ?? undefined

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
    const name = props.me().displayName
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
    <div class={cx(page.frame, "mx-auto flex w-full max-w-250 flex-col gap-8")}>
      <header class="flex flex-col gap-1.5">
        <h1
          class="text-3xl font-semibold text-fg-strong outline-none"
          tabIndex={-1}
          data-route-focus=""
        >
          <bdi>{greeting()}</bdi>
        </h1>
        <p class="text-lg text-fg-subtle">
          {today()} · <bdi>{props.me().workspace.name}</bdi>
        </p>
      </header>

      <Show when={!empty()} fallback={<FirstSteps me={props.me()} />}>
        <div class="grid gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <div class="flex min-w-0 flex-col gap-8">
            <Section
              title={t`Your tasks`}
              count={openCount() > 0 ? openCount() : undefined}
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
                        {(task) => <TaskRow task={task} />}
                      </For>
                    </ul>
                    <Show when={dueRows().length > ROWS + 2}>
                      <Quiet>
                        {plural(dueRows().length - ROWS - 2, {
                          one: "# more due this week",
                          other: "# more due this week",
                        })}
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
                  fallback={<Quiet>{t`You're all caught up`}</Quiet>}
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

            <ComponentSections on="home" id={props.me().userId} projectId={null} />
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

/** A section: a quiet heading with an optional count and a link to the page that has it all. */
const Section = (props: {
  title: string
  count?: number
  countLabel?: string
  more?: { href: string; label: string }
  children: JSX.Element
}) => (
  <section aria-label={props.title} class="flex min-w-0 flex-col gap-1">
    <div class="flex min-h-8 items-center gap-2">
      <h2 class="text-base font-medium text-fg-subtle">{props.title}</h2>
      <Show when={props.count}>
        {(count) => (
          <span class="text-sm text-fg-subtle tabular-nums">
            <span aria-hidden="true">{count()}</span>
            <span class="sr-only">{props.countLabel}</span>
          </span>
        )}
      </Show>
      <Show when={props.more}>
        {(more) => (
          <a
            href={more().href}
            class={cx(link, "ms-auto inline-flex items-center gap-0.5 text-sm")}
          >
            {more().label}
            <ChevronRight size={14} aria-hidden="true" class="rtl:rotate-180" />
          </a>
        )}
      </Show>
    </div>
    {props.children}
  </section>
)

const Quiet = (props: { children: JSX.Element }) => (
  <p class="py-2 text-base text-fg-subtle">{props.children}</p>
)

const DAY_MS = 86_400_000

/** Days from today (UTC, as due dates are kept) to a due date; below 0 when late. */
const daysUntil = (dueAt: Date, now: Date = new Date()) =>
  Math.floor(
    (dueAt.getTime() - Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())) /
      DAY_MS,
  )

/** When a task is due, as its row says it: late, today, a weekday this week. */
const dueText = (dueAt: Date) => {
  const days = daysUntil(dueAt)
  if (days < 0) return plural(-days, { one: "# day late", other: "# days late" })
  if (days === 0) return t`Today`
  if (days === 1) return t`Tomorrow`
  return new Intl.DateTimeFormat(i18n.locale, { weekday: "long", timeZone: "UTC" }).format(dueAt)
}

const TaskRow = (props: { task: TaskCard }) => {
  const late = () => props.task.dueAt !== null && daysUntil(props.task.dueAt) < 0
  return (
    <li class={rowClass}>
      <CircleCheck size={16} aria-hidden="true" class="shrink-0 text-fg-subtle" />
      <a href={taskPageHref(props.task)} dir="auto" class={rowLink}>
        {props.task.title}
      </a>
      <span class="shrink-0 text-sm text-fg-subtle max-sm:hidden">{taskName(props.task)}</span>
      <Show when={props.task.dueAt}>
        {(dueAt) => (
          <time
            datetime={dueAt().toISOString().slice(0, 10)}
            title={formatShortDay(dueAt())}
            class={cx(
              "ms-auto shrink-0 text-sm tabular-nums",
              late() ? "font-medium text-danger" : "text-fg-subtle",
            )}
          >
            {dueText(dueAt())}
          </time>
        )}
      </Show>
    </li>
  )
}

const WaitingRow = (props: {
  group: InboxGroup
  actor: string | undefined
  href: string
  onOpen: () => void
}) => {
  const Glyph = kindIcon(props.group.latest)
  return (
    <li class={rowClass}>
      <Glyph size={16} aria-hidden="true" class="shrink-0 text-fg-subtle" />
      <a href={props.href} class={rowLink} onClick={() => props.onOpen()}>
        <span class="text-fg-subtle">{kindLabel(props.group.latest)} · </span>
        <bdi>{notificationTitle(props.group.latest)}</bdi>
      </a>
      <span class="ms-auto flex shrink-0 items-baseline gap-1.5 text-sm text-fg-subtle">
        <Show when={props.actor}>
          {(name) => <bdi class="max-w-32 truncate max-sm:hidden">{name()}</bdi>}
        </Show>
        <time
          class="tabular-nums"
          datetime={props.group.latest.createdAt.toISOString()}
          title={formatDateTime(props.group.latest.createdAt)}
        >
          {relativeTime(props.group.latest.createdAt, new Date(), "short")}
        </time>
      </span>
    </li>
  )
}

/** A project and what changed in it: open and late tasks, unread items, its last change. */
const ProjectRow = (props: { project: ProjectSummary; unread: number; pinned?: boolean }) => {
  const activity = () => props.project.activity
  return (
    <li class={rowClass}>
      <Show
        when={props.pinned}
        fallback={<FolderKanban size={16} aria-hidden="true" class="shrink-0 text-fg-subtle" />}
      >
        <Pin size={16} role="img" aria-label={t`Pinned`} class="shrink-0 text-fg-subtle" />
      </Show>
      <a href={`/p/${props.project.slug!}/board`} dir="auto" class={rowLink}>
        {props.project.name}
      </a>
      <span class="ms-auto flex shrink-0 items-baseline gap-3 text-sm text-fg-subtle tabular-nums">
        <Show when={props.unread > 0}>
          <span class="font-medium text-accent">
            {plural(props.unread, { one: "# new", other: "# new" })}
          </span>
        </Show>
        <Show when={(activity()?.overdueTaskCount ?? 0) > 0}>
          <span class="font-medium text-danger">
            {plural(activity()!.overdueTaskCount, { one: "# late", other: "# late" })}
          </span>
        </Show>
        <span class="max-sm:hidden">
          {plural(activity()?.openTaskCount ?? 0, { one: "# open", other: "# open" })}
        </span>
        <Show when={activity()}>
          {(known) => (
            <time
              datetime={known().lastActivityAt.toISOString()}
              title={formatDateTime(known().lastActivityAt)}
            >
              {relativeTime(known().lastActivityAt, new Date(), "short")}
            </time>
          )}
        </Show>
      </span>
    </li>
  )
}

const PlainRow = (props: { icon: Icon; href: string; label: string; hint?: string }) => (
  <li class={rowClass}>
    <props.icon size={16} aria-hidden="true" class="shrink-0 text-fg-subtle" />
    <a href={props.href} dir="auto" class={rowLink}>
      {props.label}
    </a>
    <Show when={props.hint}>
      {(hint) => (
        <bdi class="ms-auto max-w-1/2 shrink-0 truncate text-sm text-fg-subtle">{hint()}</bdi>
      )}
    </Show>
  </li>
)

/**
 * An empty workspace: three steps to start with, each one action. What the person may not do
 * (create a project, invite) is left out of the actions, never shown disabled.
 */
const FirstSteps = (props: { me: Me }) => {
  const router = useRouter()
  const steps = () =>
    [
      holds(props.me, "projects.create")
        ? {
            icon: FolderPlus,
            title: t`Create a project`,
            text: t`A project holds a board of tasks, and the docs and talk around them.`,
            href: "/projects?new=1",
            action: t`New project`,
          }
        : undefined,
      holds(props.me, "invites.create") && hasScreen(router, "/admin/invites")
        ? {
            icon: UserPlus,
            title: t`Invite your team`,
            text: t`Work goes faster with the people it is for. Invite them by email.`,
            href: "/admin/invites",
            action: t`Invite people`,
          }
        : undefined,
      {
        icon: UserRound,
        title: t`Make your profile yours`,
        text: t`Your name, picture, language and time zone, as others see them.`,
        href: "/settings/profile",
        action: t`Open your profile`,
      },
    ].filter((step) => step !== undefined)
  return (
    <section aria-label={t`First steps`} class="flex flex-col gap-3">
      <h2 class="text-base font-medium text-fg-subtle">{t`First steps`}</h2>
      <ol class="flex flex-col">
        <For each={steps()}>
          {(step, index) => (
            <li class="flex items-start gap-4 border-b border-hairline py-4 last:border-b-0">
              <span
                aria-hidden="true"
                class="flex size-7 shrink-0 items-center justify-center rounded-full bg-tint text-sm font-medium text-fg tabular-nums"
              >
                {index() + 1}
              </span>
              <div class="flex min-w-0 flex-1 flex-col gap-1">
                <h3 class="text-base font-medium text-fg-strong">{step.title}</h3>
                <p class="text-base text-fg-subtle">{step.text}</p>
              </div>
              <a
                href={step.href}
                class={cx(link, "inline-flex shrink-0 items-center gap-1.5 py-1 text-base")}
              >
                <step.icon size={16} aria-hidden="true" />
                {step.action}
              </a>
            </li>
          )}
        </For>
      </ol>
    </section>
  )
}
