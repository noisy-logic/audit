import type { Notification } from "@audit/domain/notifications/schema"
import { IconButton } from "@audit/kit/button"
import { cx } from "@audit/kit/recipes.ts"
import { formatDateTime } from "@audit/web-core/format"
import { type InboxGroup, relativeTime, snippetOf } from "@audit/web-core/inbox"
import { plural, t } from "@lingui/core/macro"
import Archive from "lucide-solid/icons/archive"
import ArchiveRestore from "lucide-solid/icons/archive-arrow-up"
import Mail from "lucide-solid/icons/mail"
import MailOpen from "lucide-solid/icons/mail-open"
import { Show } from "solid-js"
import { Dynamic } from "solid-js/web"
import { kindIcon, kindLabel } from "./kind.ts"
import { NotificationSubject } from "./notification-subject.tsx"

/**
 * One item of the inbox: its latest notification, how many there are, and its actions. The row
 * stays while its item changes (read, a newer notification), so focus stays on it.
 */
export const InboxRow = (props: {
  group: InboxGroup
  archived: boolean
  active: boolean
  tabbable: boolean
  actor: (userId: NonNullable<Notification["actorId"]>) => string | undefined
  href: string | undefined
  onFocus: () => void
  onOpen: () => void
  onToggleRead: () => void
  onToggleArchived: () => void
}) => {
  const latest = () => props.group.latest
  const actor = () => (latest().actorId === null ? undefined : props.actor(latest().actorId!))
  const snippet = () => snippetOf(latest())
  const unread = () => props.group.unread > 0
  return (
    // The row's link reaches over the whole row, so all of it takes a tap; the row clips what
    // overflows it (the link's read-only text, absolutely placed, would widen the page).
    <div
      class={cx(
        "group/row relative flex items-start gap-3 overflow-clip border-b border-hairline px-6 py-2.5 md:px-8 lg:px-10",
        props.active && "bg-tint",
      )}
    >
      <span class="mt-2 block size-2 shrink-0" aria-hidden="true">
        <Show when={unread()}>
          <span class="block size-2 rounded-full bg-accent" />
        </Show>
      </span>
      <Dynamic
        component={kindIcon(latest())}
        size={16}
        aria-hidden="true"
        class="mt-0.5 shrink-0 text-fg-subtle"
      />
      <div class="flex min-w-0 flex-1 flex-col gap-0.5">
        <a
          data-row-link=""
          href={props.href ?? "#"}
          tabIndex={props.tabbable ? 0 : -1}
          aria-disabled={props.href === undefined ? "true" : undefined}
          class={cx(
            "min-w-0 rounded-sm text-base outline-none after:absolute after:inset-0 focus-visible:ring-2 focus-visible:ring-focus",
            // On a phone the subject may take two lines: it is what tells the rows apart.
            "truncate max-sm:line-clamp-2 max-sm:whitespace-normal",
            unread() ? "font-medium text-fg-strong" : "text-fg",
          )}
          onFocus={() => props.onFocus()}
          onClick={(event) => {
            if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return
            event.preventDefault()
            props.onOpen()
          }}
        >
          {/* What it is about first: the kind is the glyph's and the line under it. */}
          <NotificationSubject notification={latest()} />
          <span class="sr-only">{`, ${kindLabel(latest())}`}</span>
          <Show when={unread()}>
            <span class="sr-only">{`, ${t`unread`}`}</span>
          </Show>
        </a>
        <p class="flex min-w-0 items-baseline gap-1.5 text-sm text-fg-subtle">
          <span class="shrink-0" aria-hidden="true">
            {kindLabel(latest())}
          </span>
          <span aria-hidden="true">·</span>
          <Show when={actor()}>
            {(name) => (
              <>
                <bdi class="max-w-40 shrink-0 truncate">{name()}</bdi>
                <span aria-hidden="true">·</span>
              </>
            )}
          </Show>
          <time
            class="shrink-0 tabular-nums"
            datetime={latest().createdAt.toISOString()}
            title={formatDateTime(latest().createdAt)}
          >
            {relativeTime(latest().createdAt, new Date(), "short")}
          </time>
          <Show when={props.group.items.length > 1}>
            <span aria-hidden="true">·</span>
            <span class="shrink-0 tabular-nums">
              {plural(props.group.items.length, {
                one: "# notification",
                other: "# notifications",
              })}
            </span>
          </Show>
          <Show when={snippet() !== ""}>
            <span aria-hidden="true">·</span>
            <span dir="auto" class="min-w-0 truncate">
              {snippet()}
            </span>
          </Show>
        </p>
      </div>
      <div class="relative flex shrink-0 items-center gap-0.5 opacity-100 md:opacity-0 md:group-hover/row:opacity-100 md:group-focus-within/row:opacity-100 pointer-coarse:opacity-100">
        <IconButton
          size="sm"
          tabIndex={-1}
          icon={unread() ? MailOpen : Mail}
          label={unread() ? t`Mark as read` : t`Mark as unread`}
          shortcut="R"
          onClick={() => props.onToggleRead()}
        />
        <IconButton
          size="sm"
          tabIndex={-1}
          icon={props.archived ? ArchiveRestore : Archive}
          label={props.archived ? t`Unarchive` : t`Archive`}
          shortcut="E"
          onClick={() => props.onToggleArchived()}
        />
      </div>
    </div>
  )
}
