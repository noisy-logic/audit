import type { TaskId } from "@audit/domain/ids"
import type { Notification } from "@audit/domain/notifications/schema"
import { parseTaskRef } from "@audit/domain/projects/refs"
import { Button, IconButton } from "@audit/kit/button"
import { SegmentedControl } from "@audit/kit/choice"
import { EmptyState, ErrorState } from "@audit/kit/empty"
import { createMedia } from "@audit/kit/media.ts"
import { PageHeader } from "@audit/kit/page"
import { cx, link, page } from "@audit/kit/recipes.ts"
import { createAttachedRef } from "@audit/kit/attached.ts"
import { createVirtualRows } from "@audit/kit/virtualizer.ts"
import { taskHref } from "@audit/web-core/entity-links"
import { formatDateTime, formatLocalDay } from "@audit/web-core/format"
import { i18n } from "@audit/web-core/i18n"
import {
  groupByDay,
  groupByItem,
  type InboxGroup,
  inboxHref,
  inView,
  relativeTime,
  snippetOf,
} from "@audit/web-core/inbox"
import {
  readAllNotifications,
  setNotificationsArchived,
  setNotificationsRead,
} from "@audit/web-core/inbox-actions"
import type { InboxView } from "@audit/web-core/inbox-views"
import { membersQuery, notificationsQuery, sessionQuery } from "@audit/web-core/queries"
import { toast } from "@audit/web-core/toast"
import { plural, t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import { useNavigate, useRouter } from "@tanstack/solid-router"
import Archive from "lucide-solid/icons/archive"
import ArchiveRestore from "lucide-solid/icons/archive-arrow-up"
import CheckCheck from "lucide-solid/icons/check-check"
import ExternalLink from "lucide-solid/icons/external-link"
import InboxIcon from "lucide-solid/icons/inbox"
import Mail from "lucide-solid/icons/mail"
import MailOpen from "lucide-solid/icons/mail-open"
import X from "lucide-solid/icons/x"
import { createEffect, createMemo, createSignal, For, on, Show, Suspense } from "solid-js"
import { TaskById } from "../board/board-panel.tsx"
import { hasScreen } from "../shell/nav.ts"
import { usePageTitle } from "../shell/page-title.ts"
import { TaskSkeleton } from "../tasks/task-loader.tsx"
import { kindIcon, kindLabel, notificationTitle } from "./kind.ts"

export interface InboxSearch {
  /** Left out: everything in the inbox. */
  readonly view?: Exclude<InboxView, "all">
  /** The item shown beside the list on wide screens: its group key. */
  readonly item?: string
}

type Row =
  | { readonly kind: "day"; readonly key: string; readonly date: string }
  | { readonly kind: "item"; readonly key: string; readonly group: InboxGroup }

const itemOf = (row: Row) => (row.kind === "item" ? row : undefined)

/** The comment a notification is about, to open the task at it. */
const commentOf = (notification: Notification | undefined) => {
  const comment = notification?.payload["commentId"]
  return typeof comment === "string" ? comment : undefined
}

/** Where the side pane has room beside the list. */
const WIDE = "(min-width: 64rem)"

/** The task an item is about, when the person may see it: it can open beside the list. */
const taskOf = (notification: Notification) => {
  const ref = notification.payload["ref"]
  if (typeof ref !== "string" || notification.entityId === null) return undefined
  const named = parseTaskRef(ref)
  return named === null ? undefined : { id: notification.entityId as string as TaskId, ...named }
}

/**
 * The inbox: what concerns the person, one row per item, newest first and by day. Views narrow it
 * (unread, mentions, assigned, read, archived). Keys: j/k or the arrows move, Enter opens, r marks
 * read or unread, e archives or brings back. On a wide screen a task opens beside the list.
 */
export const InboxPage = (props: {
  search: () => InboxSearch
  setSearch: (next: InboxSearch, replace?: boolean) => void
}) => {
  const queryClient = useQueryClient()
  const router = useRouter()
  const navigate = useNavigate()
  const view = (): InboxView => props.search().view ?? "all"
  const archived = () => view() === "archived"
  const inbox = useQuery(() => notificationsQuery(archived()))
  const open = useQuery(() => ({ ...notificationsQuery(false), enabled: archived() }))
  const members = useQuery(() => membersQuery)
  const session = useQuery(() => ({ ...sessionQuery, enabled: false }))
  const wide = createMedia(WIDE)

  usePageTitle(() => t`Inbox`)

  const names = createMemo(
    () => new Map((members.data ?? []).map((member) => [member.userId, member.displayName])),
  )
  const groups = createMemo(() =>
    groupByItem((inbox.data ?? []).filter((notification) => inView(notification, view()))),
  )
  const unread = () =>
    ((archived() ? open.data : inbox.data) ?? []).filter((item) => item.readAt === null).length
  const rows = createMemo((): ReadonlyArray<Row> => {
    const zone = session.data?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
    return groupByDay(groups(), zone).flatMap((day) => [
      { kind: "day" as const, key: `day:${day.date}`, date: day.date },
      ...day.groups.map((group) => ({ kind: "item" as const, key: group.key, group })),
    ])
  })
  const itemIndexes = createMemo(() =>
    rows().flatMap((row, index) => (row.kind === "item" ? [index] : [])),
  )

  // The row the keys act on, by its item: it stays on its item while rows come and go.
  const [activeKey, setActiveKey] = createSignal<string>()
  const activeIndex = () => {
    const found = rows().findIndex((row) => row.key === activeKey())
    return found === -1 ? itemIndexes()[0] : found
  }

  const [scroller, scrollerRef] = createAttachedRef<HTMLDivElement>()
  const virtual = createVirtualRows<HTMLDivElement>({
    get count() {
      return rows().length
    },
    getScrollElement: () => scroller() ?? null,
    estimateSize: (index) => (rows()[index]?.kind === "day" ? 36 : 64),
    getItemKey: (index) => rows()[index]?.key ?? index,
    overscan: 8,
  })

  const shown = createMemo(() => {
    const key = props.search().item
    return key === undefined ? undefined : groups().find((group) => group.key === key)
  })
  const shownTask = () => {
    const group = shown()
    return group === undefined ? undefined : taskOf(group.latest)
  }
  // The item beside the list went (archived, filtered out): the pane closes with it.
  createEffect(
    on(groups, () => {
      if (props.search().item !== undefined && shown() === undefined && inbox.data !== undefined) {
        props.setSearch({ ...props.search(), item: undefined }, true)
      }
    }),
  )

  const report = (error: unknown) => {
    console.error("Inbox change failed", error)
    toast({ tone: "error", title: t`Something went wrong. Try again.` })
  }
  const toggleRead = (group: InboxGroup) =>
    void setNotificationsRead(queryClient, group.items, group.unread > 0).catch(report)
  const toggleArchived = (group: InboxGroup) =>
    void setNotificationsArchived(queryClient, group.items, !archived()).catch(report)

  /** Opens an item: beside the list when it is a task and there is room, else on its page. */
  const openItem = (group: InboxGroup) => {
    if (group.unread > 0) void setNotificationsRead(queryClient, group.items, true).catch(report)
    if (wide() && taskOf(group.latest) !== undefined) {
      props.setSearch({ ...props.search(), item: group.key })
      return
    }
    const href = inboxHref(group.latest)
    if (href !== null && hasScreen(router, href)) void navigate({ href })
  }

  const focusRow = (index: number | undefined) => {
    const row = index === undefined ? undefined : rows()[index]
    if (row === undefined) return
    setActiveKey(row.key)
    virtual.instance.scrollToIndex(index!, { align: "auto" })
    requestAnimationFrame(() =>
      scroller()
        ?.querySelector<HTMLElement>(`[data-row-key="${CSS.escape(row.key)}"] [data-row-link]`)
        ?.focus(),
    )
  }
  const move = (step: number) => {
    const items = itemIndexes()
    const at = items.indexOf(activeIndex() ?? -1)
    focusRow(items[Math.min(Math.max(at + step, 0), items.length - 1)])
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return
    const row = rows()[activeIndex() ?? -1]
    const group = row?.kind === "item" ? row.group : undefined
    const keys: Readonly<Record<string, () => void>> = {
      j: () => move(1),
      ArrowDown: () => move(1),
      k: () => move(-1),
      ArrowUp: () => move(-1),
      Home: () => focusRow(itemIndexes()[0]),
      End: () => focusRow(itemIndexes().at(-1)),
      r: () => group !== undefined && toggleRead(group),
      e: () => group !== undefined && toggleArchived(group),
    }
    const run = keys[event.key]
    if (run === undefined) return
    event.preventDefault()
    run()
  }

  const views = () => [
    { value: "all", label: t`All` },
    { value: "unread", label: t`Unread` },
    { value: "mentions", label: t`Mentions` },
    { value: "assignments", label: t`Assigned` },
    { value: "read", label: t`Read` },
    { value: "archived", label: t`Archived` },
  ]

  const dayLabel = (date: string) => {
    const today = new Date()
    const iso = (day: Date) =>
      `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`
    if (date === iso(today)) return t`Today`
    const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1)
    if (date === iso(yesterday)) return t`Yesterday`
    return formatLocalDay(i18n.locale, date)
  }

  return (
    <div class="flex min-h-0 flex-1 flex-col short:flex-none">
      <div class={cx(page.frame, "flex flex-col gap-4 pb-4 md:pb-4 lg:pb-4")}>
        <PageHeader
          title={t`Inbox`}
          subtitle={
            unread() > 0 ? plural(unread(), { one: "# unread", other: "# unread" }) : undefined
          }
          actions={
            <Button
              icon={CheckCheck}
              collapse
              disabled={unread() === 0}
              onClick={() => void readAllNotifications(queryClient).catch(report)}
            >
              {t`Mark all read`}
            </Button>
          }
        />
        <div class="-mx-1 overflow-x-auto px-1 pb-1">
          <SegmentedControl
            label={t`Show`}
            options={views()}
            value={view()}
            onChange={(next) =>
              props.setSearch(next === "all" ? {} : { view: next as InboxSearch["view"] })
            }
          />
        </div>
      </div>
      <Show
        when={!inbox.isError}
        fallback={
          <div class={page.frame}>
            <ErrorState
              title={t`The inbox could not load`}
              description={t`Check your connection and try again.`}
              onRetry={() => void inbox.refetch()}
            />
          </div>
        }
      >
        <div class="flex min-h-0 flex-1 border-t border-hairline short:flex-none">
          <div
            ref={scrollerRef}
            class={cx(
              // A short window (zoomed in) scrolls the page instead: the list is as long as it is.
              "min-h-0 min-w-0 flex-1 overflow-y-auto short:overflow-visible",
              shownTask() !== undefined && "max-w-md border-e border-hairline xl:max-w-lg",
            )}
          >
            <Show
              when={inbox.isPending || rows().length > 0}
              fallback={
                <EmptyState
                  class="m-6"
                  icon={InboxIcon}
                  title={
                    archived()
                      ? t`No archived notifications.`
                      : view() === "all"
                        ? t`You are all caught up.`
                        : t`Nothing here.`
                  }
                  description={
                    archived() ? undefined : t`New mentions and assignments will show up here.`
                  }
                />
              }
            >
              {/* The list's keys (j, k, r, e…) reach it from the row link that has focus. */}
              {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
              <ul
                aria-label={t`Notifications`}
                class="relative w-full"
                style={{ height: `${virtual.total()}px` }}
                onKeyDown={onKeyDown}
              >
                <For each={virtual.rows().map((row) => row.index)}>
                  {(index) => {
                    const row = () => rows()[index]
                    return (
                      <Show when={row()}>
                        {(current) => (
                          <li
                            data-index={index}
                            data-row-key={current().key}
                            ref={(element) =>
                              queueMicrotask(() => virtual.instance.measureElement(element))
                            }
                            class="absolute inset-x-0 top-0"
                            style={{
                              transform: `translateY(${virtual.rows().find((item) => item.index === index)?.start ?? 0}px)`,
                            }}
                          >
                            <Show
                              when={itemOf(current())}
                              keyed
                              fallback={
                                <h2 class="px-6 pt-4 pb-1.5 text-sm font-medium text-fg-subtle md:px-8 lg:px-10">
                                  {current().kind === "day" ? dayLabel(current().key.slice(4)) : ""}
                                </h2>
                              }
                            >
                              {(item) => (
                                <InboxRow
                                  group={item.group}
                                  archived={archived()}
                                  active={
                                    activeKey() === item.key || props.search().item === item.key
                                  }
                                  tabbable={activeIndex() === index}
                                  actor={(id) => names().get(id)}
                                  href={(group) => {
                                    const href = inboxHref(group.latest)
                                    return href !== null && hasScreen(router, href)
                                      ? href
                                      : undefined
                                  }}
                                  onFocus={() => setActiveKey(item.key)}
                                  onOpen={openItem}
                                  onToggleRead={toggleRead}
                                  onToggleArchived={toggleArchived}
                                />
                              )}
                            </Show>
                          </li>
                        )}
                      </Show>
                    )
                  }}
                </For>
              </ul>
            </Show>
          </div>
          <Show when={shownTask()}>
            {(task) => (
              <section
                aria-label={t`Opened item`}
                class="hidden min-h-0 min-w-0 flex-1 flex-col overflow-y-auto lg:flex"
              >
                <div class="flex items-center gap-2 border-b border-hairline px-6 py-2">
                  <a
                    href={taskHref(task().slug, task().number)}
                    class={cx(link, "inline-flex items-center gap-1.5 text-base")}
                  >
                    <ExternalLink size={14} aria-hidden="true" />
                    {t`Open the task's page`}
                  </a>
                  <IconButton
                    class="ms-auto"
                    icon={X}
                    label={t`Close`}
                    onClick={() => {
                      const key = props.search().item
                      props.setSearch({ ...props.search(), item: undefined })
                      if (key !== undefined) {
                        focusRow(rows().findIndex((row) => row.key === key))
                      }
                    }}
                  />
                </div>
                <div class="px-6 py-4">
                  <Suspense fallback={<TaskSkeleton />}>
                    <TaskById
                      taskId={task().id}
                      comment={commentOf(shown()?.latest)}
                      members={members.data ?? []}
                      onTitle={() => {}}
                    />
                  </Suspense>
                </div>
              </section>
            )}
          </Show>
        </div>
      </Show>
    </div>
  )
}

/** One item of the inbox: its latest notification, how many there are, and its actions. */
const InboxRow = (props: {
  group: InboxGroup
  archived: boolean
  active: boolean
  tabbable: boolean
  actor: (userId: NonNullable<Notification["actorId"]>) => string | undefined
  href: (group: InboxGroup) => string | undefined
  onFocus: () => void
  onOpen: (group: InboxGroup) => void
  onToggleRead: (group: InboxGroup) => void
  onToggleArchived: (group: InboxGroup) => void
}) => {
  const latest = () => props.group.latest
  const Glyph = () => {
    const Icon = kindIcon(latest())
    return <Icon size={16} aria-hidden="true" class="mt-0.5 shrink-0 text-fg-subtle" />
  }
  const actor = () => (latest().actorId === null ? undefined : props.actor(latest().actorId!))
  const snippet = () => snippetOf(latest())
  const unread = () => props.group.unread > 0
  return (
    <div
      class={cx(
        "group/row flex items-start gap-3 border-b border-hairline px-6 py-2.5 md:px-8 lg:px-10",
        props.active && "bg-tint",
      )}
    >
      <span class="mt-2 block size-2 shrink-0" aria-hidden="true">
        <Show when={unread()}>
          <span class="block size-2 rounded-full bg-accent" />
        </Show>
      </span>
      <Glyph />
      <div class="flex min-w-0 flex-1 flex-col gap-0.5">
        <a
          data-row-link=""
          href={props.href(props.group) ?? "#"}
          tabIndex={props.tabbable ? 0 : -1}
          aria-disabled={props.href(props.group) === undefined ? "true" : undefined}
          class={cx(
            "min-w-0 truncate rounded-sm text-base outline-none focus-visible:ring-2 focus-visible:ring-focus",
            unread() ? "font-medium text-fg-strong" : "text-fg",
          )}
          onFocus={() => props.onFocus()}
          onClick={(event) => {
            if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return
            event.preventDefault()
            props.onOpen(props.group)
          }}
        >
          <span class="text-fg-subtle">{kindLabel(latest())}</span>
          <span class="text-fg-subtle"> · </span>
          <bdi>{notificationTitle(latest())}</bdi>
          <Show when={unread()}>
            <span class="sr-only">, {t`unread`}</span>
          </Show>
        </a>
        <p class="flex min-w-0 items-baseline gap-1.5 text-sm text-fg-subtle">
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
      <div class="flex shrink-0 items-center gap-0.5 opacity-100 md:opacity-0 md:group-hover/row:opacity-100 md:group-focus-within/row:opacity-100 pointer-coarse:opacity-100">
        <IconButton
          size="sm"
          tabIndex={-1}
          icon={unread() ? MailOpen : Mail}
          label={unread() ? t`Mark as read` : t`Mark as unread`}
          shortcut="R"
          onClick={() => props.onToggleRead(props.group)}
        />
        <IconButton
          size="sm"
          tabIndex={-1}
          icon={props.archived ? ArchiveRestore : Archive}
          label={props.archived ? t`Unarchive` : t`Archive`}
          shortcut="E"
          onClick={() => props.onToggleArchived(props.group)}
        />
      </div>
    </div>
  )
}
