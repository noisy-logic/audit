import { Plural, Trans, useLingui } from "@lingui/react/macro"
import { useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { useMemo, useState, type ReactNode } from "react"
import {
  AtSign,
  CalendarDays,
  CalendarPlus,
  Check,
  ChevronDown,
  CircleCheck,
  FilePlus,
  FileText,
  FolderKanban,
  History,
  ListChecks,
  Palette,
  Plus,
  UserPlus,
  X,
  type LucideIcon,
} from "lucide-react"
import type { EventOccurrence } from "@audit/domain/calendar/schema"
import type { DocNode } from "@audit/domain/docs/schema"
import type { Me } from "@audit/domain/identity/schema"
import type { Notification } from "@audit/domain/notifications/schema"
import { isWorkspaceAdmin } from "@audit/domain/roles"
import type { SearchHit } from "@audit/domain/search/schema"
import type { TaskCard } from "@audit/domain/tasks/schema"
import { Button } from "@audit/ui/button.tsx"
import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuLabel,
  MenuLinkItem,
  MenuSeparator,
  MenuTrigger,
} from "@audit/ui/menu.tsx"
import { Progress } from "@audit/ui/progress.tsx"
import { Skeleton } from "@audit/ui/skeleton.tsx"
import { useHitTitle } from "../chat/hit-title.ts"
import { useWideScreen } from "../chat/use-wide-screen.ts"
import { EntityContextMenu } from "../actions/entity-menu.tsx"
import type { EntityTarget } from "../actions/types.ts"
import { spaceTreeQuery } from "@audit/web-core/docs/queries"
import { ErrorMessage, PageBody, PageHeader, Pending } from "../feedback.tsx"
import { useInboxActions } from "../inbox/actions.ts"
import { NotificationSentence, useNotificationParts } from "../inbox/notification-text.tsx"
import { EntityTypeIcon, useEntityTypeLabel } from "../search/entity-type.tsx"
import {
  addDays,
  allDayDate,
  allDayInstant,
  fromWall,
  localDate,
} from "@audit/web-core/calendar/calendar"
import { docHref, linkTo, taskHref } from "@audit/web-core/entity-links"
import { inboxHref, relativeTime } from "@audit/web-core/inbox"
import {
  calendarEventsQuery,
  calendarsQuery,
  membersQuery,
  myTasksQuery,
  notificationsQuery,
  projectsQuery,
} from "@audit/web-core/queries"
import { quickFindQuery, searchResultsQuery } from "@audit/web-core/search"
import { useNow } from "../../lib/use-now.ts"

const SETUP_KEY = "audit.home.setup"
const LIST_LIMIT = 6

/** A query's state as a section shows it. */
interface SectionQuery {
  readonly isPending: boolean
  readonly isError: boolean
  readonly error: unknown
  readonly refetch: () => unknown
}

interface SectionSpec {
  readonly id: string
  readonly title: string
  readonly icon: LucideIcon
  readonly query: SectionQuery
  /** Rows; empty means the section shrinks to one line saying `empty`. */
  readonly rows: ReadonlyArray<ReactNode>
  /** Total behind the rows, when there are more than are shown. */
  readonly total?: number
  readonly empty: string
  readonly viewAll: { readonly to: string; readonly label: string }
  /** An action offered on the empty line, e.g. "New event". */
  readonly emptyAction?: { readonly to: string; readonly label: string }
}

/**
 * Home: what needs attention today first (tasks due, today's events, unread notifications), then
 * what was recent or comes next. Sections with nothing to show take one line under the cards, so
 * no empty box stands beside a full one. Owners and admins of a new workspace also get first steps.
 *
 * Below the header, the page shows a placeholder until every section and the first steps have
 * answered, then all of it at once: each answer changes the shape of what follows it (a card
 * becomes a line, a grid loses a column, first steps appear above), so showing them one by one
 * moved the rest of the page several times on every load.
 */
export function HomePage({ me }: { readonly me: Me }) {
  const { t, i18n } = useLingui()
  const tz = me.timezone
  const now = useNow()
  const today = localDate(new Date(now), tz)
  // Keyed by day, so the queries keep their keys while the page stays open on one day.
  const range = useMemo(
    () => ({
      from: (fromWall(today, "00:00", tz) ?? allDayInstant(today)).toISOString(),
      to: (
        fromWall(addDays(today, 8), "00:00", tz) ?? allDayInstant(addDays(today, 8))
      ).toISOString(),
    }),
    [today, tz],
  )

  const mine = useQuery(myTasksQuery)
  const events = useQuery(calendarEventsQuery(range.from, range.to))
  const calendars = useQuery(calendarsQuery)
  const inbox = useQuery(notificationsQuery(false))
  const recents = useQuery(quickFindQuery(""))
  const titleOf = useHitTitle()
  const space = useQuery(spaceTreeQuery)
  const projects = useQuery(projectsQuery)
  const admin = isWorkspaceAdmin(me.role)
  const members = useQuery({ ...membersQuery, enabled: admin })
  // Any doc the person can see, in the workspace space or a project.
  const anyDoc = useQuery({ ...searchResultsQuery({ types: "doc", limit: 1 }), enabled: admin })

  const partsOf = useNotificationParts()
  const typeLabel = useEntityTypeLabel()
  const inboxActions = useInboxActions()

  const day = (date: Date) => localDate(date, tz)
  const eventDay = (event: EventOccurrence) =>
    event.allDay ? allDayDate(event.startsAt) : day(event.startsAt)

  const open = useMemo(
    () =>
      (mine.data ?? [])
        .filter((task) => task.completedAt === null)
        .toSorted((a, b) => {
          if (a.dueAt === null) return b.dueAt === null ? 0 : 1
          if (b.dueAt === null) return -1
          return a.dueAt.getTime() - b.dueAt.getTime()
        }),
    [mine.data],
  )
  const dueNow = open.filter((task) => task.dueAt !== null && allDayDate(task.dueAt) <= today)
  const later = open.filter((task) => task.dueAt === null || allDayDate(task.dueAt) > today)

  const sortedEvents = useMemo(
    () => (events.data ?? []).toSorted((a, b) => a.startsAt.getTime() - b.startsAt.getTime()),
    [events.data],
  )
  // A multi-day event that started earlier is still on today.
  const todayEvents = sortedEvents.filter((event) => eventDay(event) <= today)
  const upcoming = sortedEvents.filter((event) => eventDay(event) > today)
  const colorOf = (calendarId: string) =>
    calendars.data?.find((calendar) => calendar.id === calendarId)?.color

  // Mentions and assignments first: someone asked for this person by name.
  const unread = useMemo(() => {
    const rank = (item: Notification) =>
      item.kind === "mention" ? 0 : item.kind === "task_assigned" ? 1 : 2
    return (inbox.data ?? [])
      .filter((item) => item.readAt === null)
      .toSorted((a, b) => rank(a) - rank(b))
  }, [inbox.data])

  const docs = useMemo(
    () =>
      (space.data ?? []).toSorted(
        (a, b) =>
          (b.lastEditedAt ?? b.updatedAt).getTime() - (a.lastEditedAt ?? a.updatedAt).getTime(),
      ),
    [space.data],
  )

  const dayFormat = new Intl.DateTimeFormat(i18n.locale, { weekday: "short", timeZone: tz })
  const timeFormat = new Intl.DateTimeFormat(i18n.locale, { timeStyle: "short", timeZone: tz })
  const relativeDays = new Intl.RelativeTimeFormat(i18n.locale, { numeric: "auto" })
  const daysFromToday = (date: string) =>
    Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000)

  const dueLabel = (task: TaskCard): ReactNode => {
    if (task.dueAt === null) return <span>{t`No due date`}</span>
    const offset = daysFromToday(allDayDate(task.dueAt))
    const text = relativeDays.format(offset, "day")
    return <span className={offset < 0 ? "font-medium text-danger" : undefined}>{text}</span>
  }

  const eventTime = (event: EventOccurrence, withDay: boolean) => {
    const prefix = withDay
      ? `${dayFormat.format(event.allDay ? new Date(`${eventDay(event)}T12:00:00Z`) : event.startsAt)} `
      : ""
    if (event.allDay) return `${prefix}${t`All day`}`
    return `${prefix}${timeFormat.format(event.startsAt)}–${timeFormat.format(event.endsAt)}`
  }

  const taskRow = (task: TaskCard) => (
    <Row
      key={task.id}
      to={taskHref(task.projectKey, task.key.slice(task.key.lastIndexOf("-") + 1))}
      target={{ kind: "task", task }}
      leading={<CircleCheck aria-hidden="true" className="size-4 shrink-0 text-fg-muted" />}
      title={task.title}
      meta={<span className="font-mono">{task.key}</span>}
      trailing={dueLabel(task)}
    />
  )

  const eventRow = (event: EventOccurrence, withDay: boolean) => {
    const ended = !withDay && !event.allDay && event.endsAt.getTime() < now
    return (
      <Row
        key={`${event.eventId}-${event.occurrenceStart.getTime()}`}
        to={`/calendar?event=${event.eventId}&date=${eventDay(event)}`}
        target={{ kind: "event", event }}
        leading={
          <span
            aria-hidden="true"
            className="h-4 w-1 shrink-0 rounded-full bg-fg-muted"
            style={{ backgroundColor: colorOf(event.calendarId) }}
          />
        }
        title={event.title}
        muted={ended}
        meta={
          ended
            ? [t`Ended`, event.location].filter((part) => part !== "").join(" · ")
            : event.location === ""
              ? undefined
              : event.location
        }
        trailing={<span className="tabular-nums">{eventTime(event, withDay)}</span>}
      />
    )
  }

  const notificationRow = (item: Notification) => {
    const href = inboxHref(item) ?? "/inbox"
    return (
      <Row
        key={item.id}
        to={href}
        onOpen={() => void inboxActions.setRead([item], true)}
        target={{ kind: "notification", notification: item }}
        leading={<AtSignOrDot kind={item.kind} />}
        title={<NotificationSentence parts={partsOf(item)} />}
        trailing={
          <time dateTime={item.createdAt.toISOString()}>{relativeTime(item.createdAt)}</time>
        }
      />
    )
  }

  const recentRow = (hit: SearchHit) => (
    <Row
      key={`${hit.type}:${hit.entityId}`}
      to={hit.url}
      target={{
        kind: "entity",
        ref: {
          id: hit.entityId,
          type: hit.type,
          title: titleOf(hit),
          restricted: false,
          deleted: false,
        },
        href: hit.url,
      }}
      leading={<EntityTypeIcon type={hit.type} />}
      title={titleOf(hit)}
      meta={typeLabel(hit.type)}
    />
  )

  const docRow = (doc: DocNode) => (
    <Row
      key={doc.id}
      to={docHref(doc.id, null)}
      target={{ kind: "doc", doc }}
      leading={<FileText aria-hidden="true" className="size-4 shrink-0 text-fg-muted" />}
      title={doc.title === "" ? t`Untitled` : doc.title}
      trailing={relativeTime(doc.lastEditedAt ?? doc.updatedAt)}
    />
  )

  const todaySections: ReadonlyArray<SectionSpec> = [
    {
      id: "due",
      title: t`Due or overdue`,
      icon: ListChecks,
      query: mine,
      rows: dueNow.slice(0, LIST_LIMIT).map(taskRow),
      total: dueNow.length,
      empty: t`Nothing due today.`,
      viewAll: { to: "/my-tasks", label: t`All my tasks` },
    },
    {
      id: "schedule",
      title: t`Today's schedule`,
      icon: CalendarDays,
      query: events,
      rows: todayEvents.slice(0, LIST_LIMIT).map((event) => eventRow(event, false)),
      total: todayEvents.length,
      empty: t`No events today.`,
      viewAll: { to: `/calendar?date=${today}`, label: t`Open calendar` },
      emptyAction: { to: "/calendar?new=1", label: t`New event` },
    },
    {
      id: "unread",
      title: t`Unread`,
      icon: AtSign,
      query: inbox,
      rows: unread.slice(0, LIST_LIMIT).map(notificationRow),
      total: unread.length,
      empty: t`No unread mentions or assignments.`,
      viewAll: { to: "/inbox?view=unread", label: t`Open inbox` },
    },
  ]

  const laterSections: ReadonlyArray<SectionSpec> = [
    {
      id: "recent",
      title: t`Jump back in`,
      icon: History,
      query: recents,
      rows: (recents.data ?? []).slice(0, LIST_LIMIT).map(recentRow),
      empty: t`Items you open show up here.`,
      viewAll: { to: "/search", label: t`Search` },
    },
    {
      id: "upcoming",
      title: t`Next 7 days`,
      icon: CalendarDays,
      query: events,
      rows: upcoming.slice(0, LIST_LIMIT).map((event) => eventRow(event, true)),
      total: upcoming.length,
      empty: t`Nothing in the next 7 days.`,
      viewAll: { to: "/calendar", label: t`View all` },
    },
    {
      id: "tasks",
      title: t`My tasks`,
      icon: ListChecks,
      query: mine,
      rows: later.slice(0, LIST_LIMIT).map(taskRow),
      total: later.length,
      empty: t`No other open tasks.`,
      viewAll: { to: "/my-tasks", label: t`View all` },
    },
    {
      id: "docs",
      title: t`Recent docs`,
      icon: FileText,
      query: space,
      rows: docs.slice(0, LIST_LIMIT).map(docRow),
      empty: t`No docs yet.`,
      viewAll: { to: "/docs", label: t`View all` },
      emptyAction: { to: "/docs?new=1", label: t`New doc` },
    },
  ]

  const hour = Number(
    new Intl.DateTimeFormat("en", { hour: "numeric", hourCycle: "h23", timeZone: tz }).format(now),
  )
  const greeting =
    hour >= 5 && hour < 12
      ? t`Good morning, ${me.displayName}`
      : hour >= 12 && hour < 18
        ? t`Good afternoon, ${me.displayName}`
        : t`Good evening, ${me.displayName}`
  const longDate = new Intl.DateTimeFormat(i18n.locale, { dateStyle: "full", timeZone: tz }).format(
    now,
  )

  const settled =
    [...todaySections, ...laterSections].every((section) => !section.query.isPending) &&
    (!admin || [projects, members, anyDoc].every((query) => !query.isPending))

  return (
    <PageBody>
      <PageHeader
        title={greeting}
        description={`${longDate} · ${me.workspace.name}`}
        actions={<QuickActions projects={projects.data ?? []} />}
      />
      {settled ? (
        <div className="space-y-8">
          {admin &&
            projects.data !== undefined &&
            members.data !== undefined &&
            anyDoc.data !== undefined && (
              <FirstSteps
                me={me}
                hasProject={projects.data.length > 0}
                hasTeam={members.data.length > 1}
                hasDoc={anyDoc.data.hits.length > 0}
              />
            )}
          <SectionGroup title={t`Today`} sections={todaySections} columns={3} />
          <SectionGroup title={t`Recent and coming up`} sections={laterSections} columns={2} />
        </div>
      ) : (
        <HomeSkeleton />
      )}
    </PageBody>
  )
}

/** Home while its sections load: blocks only, no titles, so nothing in it reads as content. */
function HomeSkeleton() {
  return (
    <Pending>
      <div aria-busy="true" className="@container space-y-8">
        {[3, 2].map((cards) => (
          <div
            key={cards}
            className={`grid gap-4 ${cards === 3 ? "@2xl:grid-cols-2 @4xl:grid-cols-3" : "@2xl:grid-cols-2"}`}
          >
            {Array.from({ length: cards }, (_, card) => (
              <div
                key={card}
                className="space-y-3 rounded-lg bg-surface p-4 shadow-xs ring-1 ring-line"
              >
                <Skeleton className="h-4 w-1/2" />
                {Array.from({ length: 3 }, (_, row) => (
                  <Skeleton key={row} className="h-4" />
                ))}
              </div>
            ))}
          </div>
        ))}
      </div>
    </Pending>
  )
}

/** An at sign for mentions, the unread dot for anything else. */
function AtSignOrDot({ kind }: { readonly kind: string }) {
  return kind === "mention" ? (
    <AtSign aria-hidden="true" className="size-4 shrink-0 text-accent" />
  ) : (
    <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center">
      <span className="size-2 rounded-full bg-accent" />
    </span>
  )
}

/**
 * New task (in a project), doc or event. Phones get one "New" menu holding all three, so the
 * actions take one short row instead of wrapping onto two.
 */
function QuickActions({
  projects,
}: {
  readonly projects: ReadonlyArray<{
    readonly id: string
    readonly key: string
    readonly name: string
  }>
}) {
  const { t } = useLingui()
  const wide = useWideScreen()
  const taskItems =
    projects.length === 0 ? (
      <MenuLinkItem render={<Link to="/projects" search={{ new: "1" }} />}>
        <FolderKanban aria-hidden="true" />
        {t`Create a project first`}
      </MenuLinkItem>
    ) : (
      <MenuGroup>
        <MenuLabel>{wide ? t`In project` : t`New task in project`}</MenuLabel>
        {projects.map((project) => (
          <MenuLinkItem
            key={project.id}
            render={
              <Link to="/p/$key/board" params={{ key: project.key }} search={{ new: "task" }} />
            }
          >
            <span className="font-mono text-xs text-fg-muted">{project.key}</span>
            <span className="min-w-0 truncate">{project.name}</span>
          </MenuLinkItem>
        ))}
      </MenuGroup>
    )
  if (!wide) {
    return (
      <Menu>
        <MenuTrigger render={<Button />}>
          <Plus aria-hidden="true" />
          <Trans>New</Trans>
          <ChevronDown aria-hidden="true" />
        </MenuTrigger>
        <MenuContent align="end" className="max-h-80 min-w-56 overflow-y-auto">
          <MenuLinkItem render={<Link to="/docs" search={{ new: "1" }} />}>
            <FilePlus aria-hidden="true" />
            <Trans>New doc</Trans>
          </MenuLinkItem>
          <MenuLinkItem render={<Link to="/calendar" search={{ new: "1" }} />}>
            <CalendarPlus aria-hidden="true" />
            <Trans>New event</Trans>
          </MenuLinkItem>
          <MenuSeparator />
          {taskItems}
        </MenuContent>
      </Menu>
    )
  }
  return (
    <>
      <Menu>
        <MenuTrigger render={<Button />}>
          <Plus aria-hidden="true" />
          <Trans>New task</Trans>
          <ChevronDown aria-hidden="true" />
        </MenuTrigger>
        <MenuContent align="end" className="max-h-80 min-w-56 overflow-y-auto">
          {taskItems}
        </MenuContent>
      </Menu>
      <Button variant="outline" render={<Link to="/docs" search={{ new: "1" }} />}>
        <FilePlus aria-hidden="true" />
        <Trans>New doc</Trans>
      </Button>
      <Button variant="outline" render={<Link to="/calendar" search={{ new: "1" }} />}>
        <CalendarPlus aria-hidden="true" />
        <Trans>New event</Trans>
      </Button>
    </>
  )
}

/** Cards for the sections that have rows (or an error), side by side; one line each for the rest. */
function SectionGroup({
  title,
  sections,
  columns,
}: {
  readonly title: string
  readonly sections: ReadonlyArray<SectionSpec>
  readonly columns: 2 | 3
}) {
  const full = sections.filter((section) => section.query.isError || section.rows.length > 0)
  const empty = sections.filter((section) => !section.query.isError && section.rows.length === 0)
  const grid =
    columns === 3 && full.length >= 3
      ? "@2xl:grid-cols-2 @4xl:grid-cols-3"
      : full.length >= 2
        ? "@2xl:grid-cols-2"
        : ""
  return (
    // Columns follow the room the section has, not the window: with the assistant docked beside
    // it, three cards in 720 px would cut their titles.
    <section aria-label={title} className="@container space-y-3">
      <h2 className="text-base font-semibold text-fg-strong">{title}</h2>
      {full.length > 0 && (
        <div className={`grid items-start gap-4 ${grid}`}>
          {full.map((section) => (
            <SectionCard key={section.id} section={section} />
          ))}
        </div>
      )}
      {empty.length > 0 && (
        <ul className="divide-y divide-hairline overflow-hidden rounded-lg bg-surface shadow-xs ring-1 ring-line">
          {empty.map((section) => (
            <EmptyLine key={section.id} section={section} />
          ))}
        </ul>
      )}
    </section>
  )
}

function SectionHeader({ section }: { readonly section: SectionSpec }) {
  const Icon = section.icon
  const more = section.total !== undefined && section.total > section.rows.length
  return (
    <div className="flex min-h-11 items-center gap-2 border-b border-hairline ps-4 pe-2">
      <Icon aria-hidden="true" className="size-4 shrink-0 text-fg-muted" />
      <h3 className="min-w-0 flex-1 truncate text-base font-semibold text-fg-strong">
        {section.title}
        {section.total !== undefined && section.total > 0 && (
          <span className="ms-2 text-sm font-normal text-fg-muted tabular-nums">
            {section.total}
          </span>
        )}
      </h3>
      <Button variant="ghost" size="sm" render={<Link {...linkTo(section.viewAll.to)} />}>
        {more ? (
          <Plural value={(section.total ?? 0) - section.rows.length} one="# more" other="# more" />
        ) : (
          section.viewAll.label
        )}
      </Button>
    </div>
  )
}

function SectionCard({ section }: { readonly section: SectionSpec }) {
  const { query } = section
  return (
    <div className="min-w-0 overflow-hidden rounded-lg bg-surface shadow-xs ring-1 ring-line">
      <SectionHeader section={section} />
      {query.isError ? (
        <div className="p-3">
          <ErrorMessage error={query.error} onRetry={() => void query.refetch()} />
        </div>
      ) : (
        <ul className="divide-y divide-hairline py-0.5">{section.rows}</ul>
      )}
    </div>
  )
}

function EmptyLine({ section }: { readonly section: SectionSpec }) {
  const Icon = section.icon
  return (
    <li className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-1.5">
      <Icon aria-hidden="true" className="size-4 shrink-0 text-fg-muted" />
      <h3 className="text-base font-medium text-fg-strong">{section.title}</h3>
      <p className="min-w-0 flex-1 text-base text-fg-muted">{section.empty}</p>
      <div className="flex items-center gap-1">
        {section.emptyAction !== undefined && (
          <Button variant="outline" size="sm" render={<Link {...linkTo(section.emptyAction.to)} />}>
            <Plus aria-hidden="true" />
            {section.emptyAction.label}
          </Button>
        )}
        <Button variant="ghost" size="sm" render={<Link {...linkTo(section.viewAll.to)} />}>
          {section.viewAll.label}
        </Button>
      </div>
    </li>
  )
}

/** A row: one link the size of the row, with the entity's context menu. */
function Row({
  to,
  target,
  leading,
  title,
  meta,
  trailing,
  muted = false,
  onOpen,
}: {
  readonly to: string
  readonly target: EntityTarget
  readonly leading: ReactNode
  readonly title: ReactNode
  readonly meta?: ReactNode
  readonly trailing?: ReactNode
  readonly muted?: boolean
  readonly onOpen?: () => void
}) {
  return (
    <EntityContextMenu target={target}>
      <li>
        <Link
          {...linkTo(to)}
          onClick={onOpen}
          className="flex min-h-10 items-center gap-3 px-4 py-2 outline-none hover:bg-tint/60 focus-visible:bg-tint/60 focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset max-md:min-h-11"
        >
          {leading}
          <span className="min-w-0 flex-1">
            <span className={`line-clamp-2 text-base ${muted ? "text-fg-muted" : "text-fg"}`}>
              {title}
            </span>
            {meta !== undefined && (
              <span className="block truncate text-xs text-fg-muted">{meta}</span>
            )}
          </span>
          {trailing !== undefined && (
            <span className="shrink-0 text-xs text-fg-muted">{trailing}</span>
          )}
        </Link>
      </li>
    </EntityContextMenu>
  )
}

/**
 * First steps for the owners and admins of a new workspace: each step links to where it is done
 * and ticks itself once it is. Hidden once every step is done, or when dismissed.
 */
function FirstSteps({
  me,
  hasProject,
  hasTeam,
  hasDoc,
}: {
  readonly me: Me
  readonly hasProject: boolean
  readonly hasTeam: boolean
  readonly hasDoc: boolean
}) {
  const { t } = useLingui()
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(SETUP_KEY) === "dismissed")
  if (dismissed) return null
  const steps: ReadonlyArray<{
    readonly id: string
    readonly icon: LucideIcon
    readonly title: string
    readonly description: string
    readonly to: string
    readonly action: string
    readonly done: boolean
  }> = [
    {
      id: "project",
      icon: FolderKanban,
      title: t`Create a project`,
      description: t`Projects hold a board, a list, docs and a calendar for one piece of work.`,
      to: "/projects?new=1",
      action: t`New project`,
      done: hasProject,
    },
    {
      id: "invite",
      icon: UserPlus,
      title: t`Invite your team`,
      description: t`Send invite links so people can join ${me.workspace.name}.`,
      to: "/admin/invites",
      action: t`Invite people`,
      done: hasTeam,
    },
    {
      id: "doc",
      icon: FilePlus,
      title: t`Write your first doc`,
      description: t`Notes, specs and handbooks live in docs, linked to tasks and chats.`,
      to: "/docs?new=1",
      action: t`New doc`,
      done: hasDoc,
    },
    {
      id: "brand",
      icon: Palette,
      title: t`Make it yours`,
      description: t`Set the workspace name, logo and accent colour.`,
      to: "/admin/branding",
      action: t`Open branding`,
      done: false,
    },
  ]
  const done = steps.filter((step) => step.done).length
  // Branding has no "done" signal: once the rest is done, the card has served its purpose.
  if (done >= steps.length - 1) return null
  const dismiss = () => {
    localStorage.setItem(SETUP_KEY, "dismissed")
    setDismissed(true)
  }
  return (
    <section
      aria-labelledby="first-steps-title"
      className="overflow-hidden rounded-lg bg-surface shadow-xs ring-1 ring-line"
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-hairline px-4 py-3">
        <div className="min-w-0 flex-1 space-y-0.5">
          <h2 id="first-steps-title" className="text-base font-semibold text-fg-strong">
            <Trans>Set up your workspace</Trans>
          </h2>
          <p className="text-sm text-fg-muted">
            <Trans>
              {done} of {steps.length} done
            </Trans>
          </p>
        </div>
        <Progress
          value={(done / steps.length) * 100}
          className="w-32"
          aria-label={t`Setup progress`}
        />
        <Button variant="ghost" size="icon-sm" aria-label={t`Hide first steps`} onClick={dismiss}>
          <X aria-hidden="true" />
        </Button>
      </div>
      <ol className="grid divide-hairline md:grid-cols-2 md:divide-x xl:grid-cols-4">
        {steps.map((step) => {
          const Icon = step.done ? Check : step.icon
          return (
            <li key={step.id} className="flex gap-3 border-b border-hairline p-4 xl:border-b-0">
              <span
                className={`flex size-8 shrink-0 items-center justify-center rounded-full ${step.done ? "bg-success/15 text-success" : "bg-recessed text-fg-muted"}`}
              >
                <Icon aria-hidden="true" className="size-4" />
              </span>
              <div className="min-w-0 flex-1 space-y-1">
                <h3
                  className={`text-base font-medium ${step.done ? "text-fg-muted line-through" : "text-fg-strong"}`}
                >
                  {step.title}
                  {step.done && <span className="sr-only"> {t`(done)`}</span>}
                </h3>
                <p className="text-sm text-fg-muted">{step.description}</p>
                {!step.done && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="mt-1"
                    render={<Link {...linkTo(step.to)} />}
                  >
                    {step.action}
                  </Button>
                )}
              </div>
            </li>
          )
        })}
      </ol>
    </section>
  )
}
