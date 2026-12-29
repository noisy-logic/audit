import type { ProjectSummary } from "@audit/domain/projects/schema"
import type { TaskCard } from "@audit/domain/tasks/schema"
import type { Icon } from "@audit/kit/button"
import { cx } from "@audit/kit/recipes.ts"
import { taskName, taskPageHref } from "@audit/web-core/entity-links"
import { formatDateTime, formatShortDay } from "@audit/web-core/format"
import { i18n } from "@audit/web-core/i18n"
import { type InboxGroup, relativeTime } from "@audit/web-core/inbox"
import { plural, t } from "@lingui/core/macro"
import CircleCheck from "lucide-solid/icons/circle-check"
import FolderKanban from "lucide-solid/icons/folder-kanban"
import Pin from "lucide-solid/icons/pin"
import { Show } from "solid-js"
import { Dynamic } from "solid-js/web"
import { isCoreKind, kindIcon, kindLabel } from "../inbox/kind.ts"
import { NotificationSubject } from "../inbox/notification-subject.tsx"

// The row's link reaches over the whole row (`after:inset-0`), so all of its 44 px take a tap. The
// row clips what overflows it: the link's read-only text, absolutely placed, would otherwise widen
// the page on a phone.
const rowClass =
  "relative flex min-h-11 items-center gap-3 overflow-clip border-b border-hairline py-2 last:border-b-0 text-base [overflow-clip-margin:4px]"
const rowLink =
  "min-w-0 truncate rounded-sm text-fg-strong underline-offset-2 after:absolute after:inset-0 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"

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

/**
 * A task of the person's: its title, its project and when it is due, red when late. The title
 * keeps the room; the project gives way first. Its ref is read out with the title.
 */
export const TaskRow = (props: { task: TaskCard; project: string | undefined }) => {
  const late = () => props.task.dueAt !== null && daysUntil(props.task.dueAt) < 0
  return (
    <li class={rowClass}>
      <CircleCheck size={16} aria-hidden="true" class="shrink-0 text-fg-subtle" />
      <a href={taskPageHref(props.task)} class={rowLink}>
        <bdi>{props.task.title}</bdi>
        <span class="sr-only">, {taskName(props.task)}</span>
      </a>
      <Show when={props.project}>
        {(project) => (
          <bdi class="max-w-40 shrink-0 truncate text-sm text-fg-subtle max-sm:hidden">
            {project()}
          </bdi>
        )}
      </Show>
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

/**
 * An unread item of the inbox: what it is about, who did it and when. Its kind is its glyph (and
 * read out); the title has the row's room.
 */
export const WaitingRow = (props: {
  group: InboxGroup
  actor: string | undefined
  href: string
  onOpen: () => void
}) => (
  <li class={rowClass}>
    <Dynamic
      component={kindIcon(props.group.latest)}
      size={16}
      aria-hidden="true"
      class="shrink-0 text-fg-subtle"
    />
    <a
      href={props.href}
      class={rowLink}
      title={kindLabel(props.group.latest)}
      onClick={() => props.onOpen()}
    >
      {/* Core's glyphs say what waits (a mention, a reply); a component's mark only says whose it
          is, so its kind is written out: "Invited to an event: Hiring sync". */}
      <Show
        when={!isCoreKind(props.group.latest)}
        fallback={<span class="sr-only">{kindLabel(props.group.latest)} · </span>}
      >
        <span class="text-fg-subtle">{kindLabel(props.group.latest)}: </span>
      </Show>
      <NotificationSubject notification={props.group.latest} quietRef />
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

/** A project and what is new in it: unread items, late and open tasks. */
export const ProjectRow = (props: {
  project: ProjectSummary
  unread: number
  pinned?: boolean
}) => {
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
          <span class="font-medium text-fg-strong">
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
      </span>
    </li>
  )
}

/** A doc, task or project by its title, with where it is. */
export const PlainRow = (props: { icon: Icon; href: string; label: string; hint?: string }) => (
  <li class={rowClass}>
    <Dynamic component={props.icon} size={16} aria-hidden="true" class="shrink-0 text-fg-subtle" />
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
