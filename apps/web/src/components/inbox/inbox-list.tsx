import { Plural, Trans, useLingui } from "@lingui/react/macro"
import { Link, useNavigate } from "@tanstack/react-router"
import { useEffect, useMemo, useRef, useState } from "react"
import { Archive, ArchiveRestore, Mail, MailOpen } from "lucide-react"
import type { Notification } from "@audit/domain/notifications/schema"
import { Badge } from "@audit/ui/badge.tsx"
import { Button } from "@audit/ui/button.tsx"
import { Checkbox } from "@audit/ui/checkbox.tsx"
import { Kbd } from "@audit/ui/kbd.tsx"
import { TableCard } from "@audit/ui/table.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "@audit/ui/tooltip.tsx"
import { addDays, localDate } from "@audit/web-core/calendar/calendar"
import { linkTo } from "@audit/web-core/entity-links"
import {
  groupByDay,
  groupByItem,
  inboxHref,
  relativeTime,
  snippetOf,
  type InboxGroup,
} from "@audit/web-core/inbox"
import { useInboxActions } from "./actions.ts"
import { EntityActionsButton, EntityContextMenu } from "../actions/entity-menu.tsx"
import type { EntityTarget } from "../actions/types.ts"
import { ErrorMessage } from "../feedback.tsx"
import { registerShortcut } from "@audit/web-core/shortcuts/keys"
import {
  NotificationAvatar,
  NotificationSentence,
  useNotificationParts,
} from "./notification-text.tsx"

/** The keys the inbox list answers to. */
const INBOX_KEYS = ["j", "ArrowDown", "k", "ArrowUp", "x", "r", "e", "Escape"]

/**
 * The inbox: one row per item, under a heading per day. j/k (or arrows) move between rows, Enter
 * opens the focused one, x selects it, r toggles read and e archives (or unarchives), for the
 * selection when there is one. Opening an item marks it read.
 */
export function InboxList({
  notifications,
  archived,
  timezone,
}: {
  readonly notifications: ReadonlyArray<Notification>
  readonly archived: boolean
  readonly timezone: string
}) {
  const { t, i18n } = useLingui()
  const navigate = useNavigate()
  const partsOf = useNotificationParts()
  const actions = useInboxActions()
  const groups = useMemo(() => groupByItem(notifications), [notifications])
  const days = useMemo(() => groupByDay(groups, timezone), [groups, timezone])
  const [active, setActive] = useState(0)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const listRef = useRef<HTMLDivElement>(null)
  const index = Math.min(active, Math.max(groups.length - 1, 0))

  // Items that left the list (archived, filtered out) leave the selection too.
  const chosen = groups.filter((group) => selected.has(group.key))
  const chosenItems = chosen.flatMap((group) => group.items)

  const today = localDate(new Date(), timezone)
  const yesterday = addDays(today, -1)
  const dayLabel = (date: string) => {
    if (date === today) return t`Today`
    if (date === yesterday) return t`Yesterday`
    const instant = new Date(`${date}T12:00:00Z`)
    const recent = date >= addDays(today, -6)
    return new Intl.DateTimeFormat(i18n.locale, {
      timeZone: "UTC",
      ...(recent ? { weekday: "long" } : { dateStyle: "medium" }),
    }).format(instant)
  }
  const timeFormat = new Intl.DateTimeFormat(i18n.locale, {
    timeStyle: "short",
    timeZone: timezone,
  })

  const open = (group: InboxGroup) => {
    if (group.unread > 0) void actions.setRead(group.items, true)
    const href = inboxHref(group.latest)
    if (href !== null) void navigate({ href })
  }

  const toggleRead = (items: ReadonlyArray<Notification>) =>
    void actions.setRead(
      items,
      items.some((item) => item.readAt === null),
    )

  const toggleArchive = (items: ReadonlyArray<Notification>) =>
    void actions.setArchived(items, !archived)

  const toggleSelected = (key: string) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })

  const focusRow = (position: number) => {
    setActive(position)
    const key = groups[position]?.key
    if (key === undefined) return
    listRef.current
      ?.querySelector<HTMLElement>(`[data-inbox-row="${CSS.escape(key)}"] [data-inbox-open]`)
      ?.focus()
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const group = groups[index]
      if (group === undefined) return
      const targets = chosen.length > 0 ? chosenItems : group.items
      switch (event.key) {
        case "j":
        case "ArrowDown":
          event.preventDefault()
          focusRow(Math.min(index + 1, groups.length - 1))
          return
        case "k":
        case "ArrowUp":
          event.preventDefault()
          focusRow(Math.max(index - 1, 0))
          return
        case "x":
          toggleSelected(group.key)
          return
        case "r":
          toggleRead(targets)
          return
        case "e":
          toggleArchive(targets)
          if (chosen.length > 0) setSelected(new Set())
          return
        case "Escape":
          if (selected.size > 0) setSelected(new Set())
          return
      }
    }
    return registerShortcut({ keys: INBOX_KEYS, run: onKeyDown })
    // Handlers close over the current rows; re-register when they change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groups, index, archived, selected])

  const allSelected = chosen.length === groups.length && groups.length > 0
  const someUnread = chosenItems.some((item) => item.readAt === null)

  const toolbar = (
    <>
      <label className="flex min-h-8 items-center gap-2 text-sm text-fg-muted max-md:min-h-11">
        <Checkbox
          checked={allSelected}
          indeterminate={chosen.length > 0 && !allSelected}
          onCheckedChange={(checked) =>
            setSelected(checked ? new Set(groups.map((group) => group.key)) : new Set())
          }
        />
        {chosen.length === 0 ? (
          <Trans>Select all</Trans>
        ) : (
          <Plural value={chosen.length} one="# selected" other="# selected" />
        )}
      </label>
      {chosen.length > 0 && (
        <div className="flex flex-wrap items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            disabled={actions.pending}
            onClick={() => toggleRead(chosenItems)}
          >
            {someUnread ? <MailOpen aria-hidden="true" /> : <Mail aria-hidden="true" />}
            {someUnread ? <Trans>Mark read</Trans> : <Trans>Mark unread</Trans>}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={actions.pending}
            onClick={() => {
              toggleArchive(chosenItems)
              setSelected(new Set())
            }}
          >
            {archived ? <ArchiveRestore aria-hidden="true" /> : <Archive aria-hidden="true" />}
            {archived ? <Trans>Unarchive</Trans> : <Trans>Archive</Trans>}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())}>
            <Trans>Clear selection</Trans>
          </Button>
        </div>
      )}
    </>
  )

  const footer = (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs max-md:hidden">
      <span>
        <Kbd>j</Kbd> <Kbd>k</Kbd> <Trans>move</Trans>
      </span>
      <span>
        <Kbd>Enter</Kbd> <Trans>open</Trans>
      </span>
      <span>
        <Kbd>x</Kbd> <Trans>select</Trans>
      </span>
      <span>
        <Kbd>r</Kbd> <Trans>read or unread</Trans>
      </span>
      <span>
        <Kbd>e</Kbd> {archived ? <Trans>unarchive</Trans> : <Trans>archive</Trans>}
      </span>
    </p>
  )

  let position = -1
  return (
    <>
      {actions.error !== null && <ErrorMessage error={actions.error} />}
      <TableCard toolbar={toolbar} footer={footer}>
        <div ref={listRef}>
          {days.map((day) => (
            <section key={day.date} aria-labelledby={`inbox-day-${day.date}`}>
              <h2
                id={`inbox-day-${day.date}`}
                className="border-b border-hairline bg-elevated px-3 py-1.5 text-xs font-medium text-fg-muted md:px-4"
              >
                {dayLabel(day.date)}
              </h2>
              <ul className="divide-y divide-hairline border-b border-hairline">
                {day.groups.map((group) => {
                  position += 1
                  const rowPosition = position
                  const latest = group.latest
                  const parts = partsOf(latest)
                  const snippet = snippetOf(latest)
                  const href = inboxHref(latest)
                  const isActive = rowPosition === index
                  const isSelected = selected.has(group.key)
                  const read = group.unread === 0
                  const label = [parts.actor, parts.action, parts.subject]
                    .filter((part) => part !== undefined && part !== "")
                    .join(" ")
                  const target: EntityTarget = {
                    kind: "notification",
                    notification: latest,
                    items: group.items,
                    onOpen: () => open(group),
                  }
                  const when = latest.createdAt
                  return (
                    <EntityContextMenu key={group.key} target={target}>
                      <li
                        data-inbox-row={group.key}
                        aria-current={isActive ? "true" : undefined}
                        className={`group relative flex items-start gap-3 px-3 py-2.5 md:px-4 ${isSelected ? "bg-accent/8" : isActive ? "bg-tint/70" : "hover:bg-tint/50"}`}
                      >
                        <div className="relative z-10 flex h-8 items-center">
                          <Checkbox
                            aria-label={t`Select ${label}`}
                            checked={isSelected}
                            onCheckedChange={() => toggleSelected(group.key)}
                          />
                        </div>
                        <div className="relative shrink-0">
                          <NotificationAvatar notification={latest} actor={parts.actor} />
                          {!read && (
                            <span
                              aria-hidden="true"
                              className="absolute -end-0.5 -top-0.5 size-2.5 rounded-full bg-accent ring-2 ring-surface"
                            />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-base/5">
                            {href === null ? (
                              <button
                                type="button"
                                data-inbox-open=""
                                onFocus={() => setActive(rowPosition)}
                                onClick={() => open(group)}
                                className="text-start outline-none after:absolute after:inset-0 focus-visible:after:rounded-sm focus-visible:after:ring-2 focus-visible:after:ring-focus focus-visible:after:ring-inset"
                              >
                                <NotificationSentence parts={parts} />
                              </button>
                            ) : (
                              <Link
                                {...linkTo(href)}
                                data-inbox-open=""
                                onFocus={() => setActive(rowPosition)}
                                onClick={() => {
                                  if (group.unread > 0) void actions.setRead(group.items, true)
                                }}
                                className="outline-none after:absolute after:inset-0 focus-visible:after:rounded-sm focus-visible:after:ring-2 focus-visible:after:ring-focus focus-visible:after:ring-inset"
                              >
                                <NotificationSentence parts={parts} />
                              </Link>
                            )}
                            {!read && <span className="sr-only">{t`(unread)`}</span>}
                          </p>
                          <p className="mt-0.5 text-xs text-fg-muted md:hidden">
                            <time dateTime={when.toISOString()}>
                              {day.date === today ? relativeTime(when) : timeFormat.format(when)}
                            </time>
                          </p>
                          {snippet !== "" && (
                            <p className="mt-0.5 line-clamp-2 text-sm text-fg-muted">{snippet}</p>
                          )}
                          {group.items.length > 1 && (
                            <Badge variant="secondary" className="mt-1">
                              <Plural
                                value={group.items.length}
                                one="# notification"
                                other="# notifications"
                              />
                            </Badge>
                          )}
                        </div>
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <time
                                dateTime={when.toISOString()}
                                className="relative z-10 shrink-0 pt-0.5 text-xs text-fg-muted tabular-nums max-md:hidden group-hover:md:hidden group-focus-within:md:hidden"
                              />
                            }
                          >
                            {day.date === today ? relativeTime(when) : timeFormat.format(when)}
                          </TooltipTrigger>
                          <TooltipContent>
                            {new Intl.DateTimeFormat(i18n.locale, {
                              dateStyle: "full",
                              timeStyle: "short",
                              timeZone: timezone,
                            }).format(when)}
                          </TooltipContent>
                        </Tooltip>
                        <div className="relative z-10 -my-0.5 flex shrink-0 items-center gap-0.5 md:hidden md:group-focus-within:flex md:group-hover:flex">
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            className="max-md:hidden"
                            onClick={() => toggleRead(group.items)}
                            aria-label={read ? t`Mark as unread` : t`Mark as read`}
                          >
                            {read ? <Mail aria-hidden="true" /> : <MailOpen aria-hidden="true" />}
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            className="max-md:hidden"
                            onClick={() => toggleArchive(group.items)}
                            aria-label={archived ? t`Unarchive` : t`Archive`}
                          >
                            {archived ? (
                              <ArchiveRestore aria-hidden="true" />
                            ) : (
                              <Archive aria-hidden="true" />
                            )}
                          </Button>
                          <EntityActionsButton target={target} label={t`Actions for ${label}`} />
                        </div>
                      </li>
                    </EntityContextMenu>
                  )
                })}
              </ul>
            </section>
          ))}
        </div>
      </TableCard>
    </>
  )
}
