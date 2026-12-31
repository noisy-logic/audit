import type { Notification } from "@audit/domain/notifications/schema"
import { Button } from "@audit/kit/button"
import { SegmentedControl } from "@audit/kit/choice"
import { EmptyState, ErrorState } from "@audit/kit/empty"
import { createMedia } from "@audit/kit/media.ts"
import { Select } from "@audit/kit/select"
import { PageHeader } from "@audit/kit/page"
import { cx, page } from "@audit/kit/recipes.ts"
import { createAttachedRef } from "@audit/kit/attached.ts"
import { createVirtualRows } from "@audit/kit/virtualizer.ts"
import { groupByItem, type InboxGroup, inboxHref, inView } from "@audit/web-core/inbox"
import {
  readAllNotifications,
  setNotificationsArchived,
  setNotificationsRead,
} from "@audit/web-core/inbox-actions"
import type { InboxView } from "@audit/web-core/inbox-views"
import { membersQuery, notificationsQuery, projectsQuery } from "@audit/web-core/queries"
import { toast } from "@audit/web-core/toast"
import { plural, t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import { useNavigate, useRouter } from "@tanstack/solid-router"
import CheckCheck from "lucide-solid/icons/check-check"
import InboxIcon from "lucide-solid/icons/inbox"
import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js"
import { hasScreen } from "../shell/nav.ts"
import { usePageTitle } from "../shell/page-title.ts"
import { useTopBar } from "../shell/top-bar.tsx"
import { createInboxKeyboard } from "./inbox-keyboard.ts"
import { InboxPane } from "./inbox-pane.tsx"
import { InboxRow } from "./inbox-row.tsx"
import { commentOf, dayLabel, type InboxSearch, inboxRows, type Row, taskOf } from "./inbox-rows.ts"

/** Where the side pane has room beside the list. */
const WIDE = "(min-width: 64rem)"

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
  const projects = useQuery(() => projectsQuery)
  const wide = createMedia(WIDE)
  const phone = createMedia("(max-width: 39.99rem)")

  usePageTitle(() => t`Inbox`)
  useTopBar({ phone: { title: t`Inbox` } })

  const names = createMemo(
    () => new Map((members.data ?? []).map((member) => [member.userId, member.displayName])),
  )
  const projectNames = createMemo(
    () => new Map((projects.data ?? []).map((project) => [project.id as string, project.name])),
  )
  const groups = createMemo(() =>
    groupByItem((inbox.data ?? []).filter((notification) => inView(notification, view()))),
  )
  const unread = () =>
    ((archived() ? open.data : inbox.data) ?? []).filter((item) => item.readAt === null).length
  const rows = createMemo(() => inboxRows(groups()))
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
  const starts = createMemo(
    () => new Map(virtual.rows().map((item) => [item.index, item.start] as const)),
  )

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
    toast({ tone: "error", title: t`Could not change the notification. Try again.` })
  }
  const toggleRead = (group: InboxGroup) =>
    void setNotificationsRead(queryClient, group.items, group.unread > 0).catch(report)
  const toggleArchived = (group: InboxGroup) => {
    const archiving = !archived()
    setNotificationsArchived(queryClient, group.items, archiving).then(() => {
      // The row went from under the pointer: say so, and offer it back.
      if (!archiving) return
      toast({
        tone: "success",
        title: t`Notification archived`,
        action: {
          label: t`Undo`,
          onClick: () =>
            void setNotificationsArchived(queryClient, group.items, false).catch(report),
        },
      })
    }, report)
  }
  const hrefOf = (group: InboxGroup) => {
    const href = inboxHref(group.latest)
    return href !== null && hasScreen(router, href) ? href : undefined
  }

  /** Opens an item: beside the list when it is a task and there is room, else on its page. */
  const openItem = (group: InboxGroup) => {
    if (group.unread > 0) void setNotificationsRead(queryClient, group.items, true).catch(report)
    if (wide() && taskOf(group.latest) !== undefined) {
      props.setSearch({ ...props.search(), item: group.key })
      return
    }
    const href = hrefOf(group)
    if (href !== undefined) void navigate({ href })
  }

  const keyboard = createInboxKeyboard({
    rows,
    itemIndexes,
    activeIndex,
    setActiveKey,
    scrollTo: (index) => virtual.instance.scrollToIndex(index, { align: "auto" }),
    scroller,
    onToggleRead: toggleRead,
    // The row leaves the list: focus goes on to the item after it, else the one before.
    onToggleArchived: (group) => {
      const items = itemIndexes()
      const at = items.indexOf(activeIndex() ?? -1)
      const next = rows()[items[at + 1] ?? items[at - 1] ?? -1]
      toggleArchived(group)
      if (next !== undefined) {
        keyboard.focusRow(rows().findIndex((row) => row.key === next.key))
      }
    },
  })

  const views = () => [
    { value: "all", label: t`All` },
    { value: "unread", label: t`Unread` },
    { value: "mentions", label: t`Mentions` },
    { value: "assignments", label: t`Assigned` },
    { value: "read", label: t`Read` },
    { value: "archived", label: t`Archived` },
  ]

  const chooseView = (next: string) =>
    props.setSearch(next === "all" ? {} : { view: next as InboxSearch["view"] })

  const closeItem = () => {
    const key = props.search().item
    props.setSearch({ ...props.search(), item: undefined })
    if (key !== undefined) keyboard.focusRow(rows().findIndex((row) => row.key === key))
  }

  return (
    <div
      class="flex min-h-0 flex-1 flex-col short:flex-none"
      // Escape closes the item beside the list, from the list or from inside it, as the board's
      // panel closes; whatever inside handles Escape itself (a menu, an edit) goes first. Native,
      // so an Escape in a menu drawn elsewhere (a portal) does not reach it.
      on:keydown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return
        if (props.search().item === undefined) return
        event.preventDefault()
        closeItem()
      }}
    >
      <div class={cx(page.frame, "flex flex-col gap-4 pb-4 md:pb-4 lg:pb-4")}>
        <PageHeader
          title={t`Inbox`}
          phoneTitle={false}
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
        {/* Six views do not fit a phone's row: there they are one picker. */}
        <Show
          when={!phone()}
          fallback={
            <Select
              label={t`Show`}
              hideLabel
              class="w-48"
              options={views()}
              value={view()}
              onChange={chooseView}
            />
          }
        >
          <div class="-mx-1 overflow-x-auto px-1 pb-1">
            <SegmentedControl
              label={t`Show`}
              options={views()}
              value={view()}
              onChange={chooseView}
            />
          </div>
        </Show>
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
              "min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto short:overflow-visible",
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
                onKeyDown={keyboard.onKeyDown}
              >
                <For each={virtual.rows().map((row) => row.index)}>
                  {(index) => (
                    <Show when={rows()[index]}>
                      {(row) => (
                        <li
                          data-index={index}
                          data-row-key={row().key}
                          ref={(element) =>
                            queueMicrotask(() => virtual.instance.measureElement(element))
                          }
                          class="absolute inset-x-0 top-0"
                          style={{ transform: `translateY(${starts().get(index) ?? 0}px)` }}
                        >
                          <RowBody
                            row={row()}
                            archived={archived()}
                            active={(key) => activeKey() === key || props.search().item === key}
                            tabbable={activeIndex() === index}
                            actor={(id) => names().get(id)}
                            project={(id) => projectNames().get(id) ?? undefined}
                            href={hrefOf}
                            onFocus={setActiveKey}
                            onOpen={openItem}
                            onToggleRead={toggleRead}
                            onToggleArchived={toggleArchived}
                          />
                        </li>
                      )}
                    </Show>
                  )}
                </For>
              </ul>
            </Show>
          </div>
          <Show when={shownTask()}>
            {(task) => (
              <InboxPane
                task={task()}
                comment={commentOf(shown()?.latest)}
                members={members.data ?? []}
                onClose={closeItem}
              />
            )}
          </Show>
        </div>
      </Show>
    </div>
  )
}

/** A day's heading or an item, drawn in place as the row at its index changes. */
const RowBody = (props: {
  row: Row
  archived: boolean
  active: (key: string) => boolean
  tabbable: boolean
  actor: (userId: NonNullable<Notification["actorId"]>) => string | undefined
  project: (projectId: string) => string | undefined
  href: (group: InboxGroup) => string | undefined
  onFocus: (key: string) => void
  onOpen: (group: InboxGroup) => void
  onToggleRead: (group: InboxGroup) => void
  onToggleArchived: (group: InboxGroup) => void
}) => {
  const item = () => (props.row.kind === "item" ? props.row : undefined)
  return (
    <Show
      when={item()}
      fallback={
        <h2 class="px-6 pt-4 pb-1.5 text-sm font-medium text-fg-subtle md:px-8 lg:px-10">
          {props.row.kind === "day" ? dayLabel(props.row.date) : ""}
        </h2>
      }
    >
      {(current) => (
        <InboxRow
          group={current().group}
          archived={props.archived}
          active={props.active(current().key)}
          tabbable={props.tabbable}
          actor={props.actor}
          project={props.project}
          href={props.href(current().group)}
          onFocus={() => props.onFocus(current().key)}
          onOpen={() => props.onOpen(current().group)}
          onToggleRead={() => props.onToggleRead(current().group)}
          onToggleArchived={() => props.onToggleArchived(current().group)}
        />
      )}
    </Show>
  )
}
