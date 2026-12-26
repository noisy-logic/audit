import { Trans, useLingui } from "@lingui/react/macro"
import { useQuery } from "@tanstack/react-query"
import { createFileRoute, Link } from "@tanstack/react-router"
import { useMemo } from "react"
import {
  AtSign,
  CheckCheck,
  Ellipsis,
  Inbox,
  Settings,
  UserPlus,
  Archive,
  MailOpen,
} from "lucide-react"
import { t as tMacro } from "@lingui/core/macro"
import { Button } from "@audit/ui/button.tsx"
import { Menu, MenuContent, MenuItem, MenuLinkItem, MenuTrigger } from "@audit/ui/menu.tsx"
import { Skeleton } from "@audit/ui/skeleton.tsx"
import { TableCard } from "@audit/ui/table.tsx"
import { Tabs, TabsList, TabsTrigger } from "@audit/ui/tabs.tsx"
import { useWideScreen } from "../components/chat/use-wide-screen.ts"
import { useScrollFade } from "../components/use-scroll-fade.ts"
import { useInboxActions } from "../components/inbox/actions.ts"
import { InboxList } from "../components/inbox/inbox-list.tsx"
import { EmptyState, ErrorMessage, PageBody, PageHeader, Pending } from "../components/feedback.tsx"
import { isInboxView, type InboxView } from "@audit/web-core/inbox-views"
import { inView } from "@audit/web-core/inbox"
import { notificationsQuery } from "@audit/web-core/queries"

/** `view` picks a tab; the default (`all`) keeps the URL bare. */
export interface InboxSearch {
  readonly view?: InboxView | undefined
}

export const Route = createFileRoute("/_app/inbox")({
  validateSearch: (raw: Record<string, unknown>): InboxSearch =>
    isInboxView(raw.view) && raw.view !== "all" ? { view: raw.view } : {},
  staticData: { crumb: () => ({ label: tMacro`Inbox` }) },
  component: InboxPage,
})

function InboxPage() {
  const { t } = useLingui()
  const { me } = Route.useRouteContext()
  const view = Route.useSearch({ select: (search) => search.view ?? "all" })
  const navigate = Route.useNavigate()
  const archived = view === "archived"
  const inbox = useQuery(notificationsQuery(false))
  const archive = useQuery({ ...notificationsQuery(true), enabled: archived })
  const current = archived ? archive : inbox
  const actions = useInboxActions()
  // Phones put the page's actions at the end of the tab row, in a menu, so they do not take a
  // row of their own under the description.
  const wide = useWideScreen()
  const [fadeRef, fadeClass] = useScrollFade()

  const visible = useMemo(
    () => (current.data ?? []).filter((item) => inView(item, view)),
    [current.data, view],
  )

  const unreadIn = (tab: InboxView) =>
    (inbox.data ?? []).filter((item) => item.readAt === null && inView(item, tab)).length
  const unread = unreadIn("unread")

  const tabs: ReadonlyArray<{ readonly id: InboxView; readonly label: string; count?: number }> = [
    { id: "all", label: t`All` },
    { id: "unread", label: t`Unread`, count: unread },
    { id: "mentions", label: t`Mentions`, count: unreadIn("mentions") },
    { id: "assignments", label: t`Assignments`, count: unreadIn("assignments") },
    { id: "read", label: t`Read` },
    { id: "archived", label: t`Archived` },
  ]

  return (
    <PageBody width="list">
      <PageHeader
        title={t`Inbox`}
        description={t`Mentions, assignments, due dates, and replies that concern you.`}
        actions={
          wide ? (
            <>
              <Button
                variant="ghost"
                size="icon"
                aria-label={t`Notification settings`}
                render={<Link to="/settings/notifications" />}
              >
                <Settings aria-hidden="true" />
              </Button>
              <Button
                variant="outline"
                onClick={() => void actions.readAll()}
                disabled={unread === 0 || actions.pending}
              >
                <CheckCheck aria-hidden="true" />
                <Trans>Mark all read</Trans>
              </Button>
            </>
          ) : undefined
        }
        tabs={
          <div className="flex items-center gap-1">
            <Tabs
              className="min-w-0 flex-1"
              value={view}
              onValueChange={(value) => {
                if (!isInboxView(value)) return
                void navigate({ search: value === "all" ? {} : { view: value }, replace: true })
              }}
            >
              <TabsList
                ref={fadeRef}
                aria-label={t`Show`}
                className={`max-w-full overflow-x-auto border-b-0 [scrollbar-width:none] ${fadeClass}`}
              >
                {tabs.map((tab) => (
                  <TabsTrigger key={tab.id} value={tab.id} className="max-md:min-h-11">
                    {tab.label}
                    {tab.count !== undefined && tab.count > 0 && (
                      <span className="rounded-full bg-recessed px-1.5 text-xs font-medium text-fg-muted tabular-nums">
                        {tab.count}
                      </span>
                    )}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
            {!wide && (
              <Menu>
                <MenuTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon"
                      className="shrink-0 max-md:size-11"
                      aria-label={t`Inbox actions`}
                    />
                  }
                >
                  <Ellipsis aria-hidden="true" />
                </MenuTrigger>
                <MenuContent align="end">
                  <MenuItem
                    disabled={unread === 0 || actions.pending}
                    onClick={() => void actions.readAll()}
                  >
                    <CheckCheck aria-hidden="true" />
                    <Trans>Mark all read</Trans>
                  </MenuItem>
                  <MenuLinkItem render={<Link to="/settings/notifications" />}>
                    <Settings aria-hidden="true" />
                    <Trans>Notification settings</Trans>
                  </MenuLinkItem>
                </MenuContent>
              </Menu>
            )}
          </div>
        }
      />
      {current.isError && (
        <ErrorMessage error={current.error} onRetry={() => void current.refetch()} />
      )}
      {current.isPending && !current.isError && (
        <Pending>
          <InboxSkeleton />
        </Pending>
      )}
      {current.isSuccess && visible.length === 0 && <InboxEmpty view={view} />}
      {current.isSuccess && visible.length > 0 && (
        <InboxList notifications={visible} archived={archived} timezone={me.timezone} />
      )}
    </PageBody>
  )
}

/** The list's shape while it loads: toolbar, a day heading and rows the height of real ones. */
function InboxSkeleton() {
  return (
    <TableCard aria-busy="true" toolbar={<Skeleton className="h-4 w-24" />}>
      <div className="border-b border-hairline bg-elevated px-4 py-2">
        <Skeleton className="h-3 w-16" />
      </div>
      <ul className="divide-y divide-hairline">
        {Array.from({ length: 5 }, (_, index) => (
          <li key={index} className="flex items-start gap-3 px-4 py-2.5">
            <Skeleton className="mt-2 size-4" />
            <Skeleton className="size-8 rounded-full" />
            <div className="flex-1 space-y-2 py-0.5">
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-3 w-1/3" />
            </div>
          </li>
        ))}
      </ul>
    </TableCard>
  )
}

function InboxEmpty({ view }: { readonly view: InboxView }) {
  const { t } = useLingui()
  const showAll = (
    <Button variant="outline" render={<Link to="/inbox" />}>
      <Trans>Show everything</Trans>
    </Button>
  )
  switch (view) {
    case "all":
      return (
        <EmptyState
          icon={Inbox}
          title={t`You are all caught up.`}
          description={t`New mentions and assignments will show up here.`}
          action={
            <Button variant="outline" render={<Link to="/settings/notifications" />}>
              <Trans>Choose what to be notified about</Trans>
            </Button>
          }
        />
      )
    case "unread":
      return (
        <EmptyState
          icon={MailOpen}
          title={t`No unread notifications.`}
          description={t`Everything here has been read.`}
          action={showAll}
        />
      )
    case "mentions":
      return (
        <EmptyState
          icon={AtSign}
          title={t`No mentions.`}
          description={t`When someone @mentions you in a message, task or doc, it shows up here.`}
          action={showAll}
        />
      )
    case "assignments":
      return (
        <EmptyState
          icon={UserPlus}
          title={t`No assignments.`}
          description={t`Tasks someone assigns to you, or takes off you, show up here.`}
          action={showAll}
        />
      )
    case "read":
      return (
        <EmptyState
          icon={MailOpen}
          title={t`Nothing read yet.`}
          description={t`Notifications you have opened or marked read show up here.`}
          action={showAll}
        />
      )
    case "archived":
      return (
        <EmptyState
          icon={Archive}
          title={t`No archived notifications.`}
          description={t`Archive a notification with E to clear it from your inbox; it stays here.`}
          action={showAll}
        />
      )
  }
}
