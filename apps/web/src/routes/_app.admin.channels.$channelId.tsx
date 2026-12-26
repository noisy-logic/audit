import { Trans, useLingui } from "@lingui/react/macro"
import { useInfiniteQuery, useQuery } from "@tanstack/react-query"
import { createFileRoute } from "@tanstack/react-router"
import { Eye, MessageSquare } from "lucide-react"
import type { ChannelId } from "@audit/domain/ids"
import { Avatar, AvatarFallback } from "@audit/ui/avatar.tsx"
import { Badge } from "@audit/ui/badge.tsx"
import { Button } from "@audit/ui/button.tsx"
import { Skeleton } from "@audit/ui/skeleton.tsx"
import { EmptyState, ErrorMessage, PageBody, PageHeader } from "../components/feedback.tsx"
import { initials } from "@audit/web-core/path"
import { formatDateTime } from "@audit/web-core/format"
import { adminChannelQuery, adminMessagesQuery } from "@audit/web-core/chat/queries"

export const Route = createFileRoute("/_app/admin/channels/$channelId")({
  component: AdminChannelPage,
})

/**
 * Read-only view of a member's private channel through the admin read path, reached from a
 * member's row on the members page. Every open is recorded as `admin.read_private`.
 */
function AdminChannelPage() {
  const { t } = useLingui()
  const channelId = Route.useParams().channelId as ChannelId
  const header = useQuery(adminChannelQuery(channelId))
  const timeline = useInfiniteQuery(adminMessagesQuery(channelId))

  const title = header.data === undefined ? t`Channel` : `#${header.data.channel.name}`
  // Newest page first, each page oldest message first.
  const messages = timeline.data?.pages.toReversed().flatMap((page) => page.messages) ?? []

  return (
    <PageBody width="form">
      <PageHeader
        title={header.isPending ? <Skeleton className="h-7 w-48" /> : title}
        description={t`You are reading this private channel as an administrator. Access is logged.`}
        badges={
          <Badge variant="outline">
            <Eye aria-hidden />
            <Trans>Read-only</Trans>
          </Badge>
        }
      />
      {header.isError ? (
        <div className="mb-4">
          <ErrorMessage error={header.error} onRetry={() => void header.refetch()} />
        </div>
      ) : null}
      {timeline.isPending ? (
        <div
          className="divide-y divide-hairline rounded-lg border border-hairline bg-surface"
          aria-busy="true"
        >
          {[0, 1, 2, 3].map((key) => (
            <div key={key} className="flex gap-3 p-4">
              <Skeleton className="size-8 shrink-0 rounded-md" />
              <div className="flex-1 space-y-2 pt-1">
                <Skeleton className="h-3 w-40" />
                <Skeleton className="h-3 w-3/4" />
              </div>
            </div>
          ))}
        </div>
      ) : null}
      {timeline.isError ? (
        <ErrorMessage error={timeline.error} onRetry={() => void timeline.refetch()} />
      ) : null}
      {timeline.data !== undefined && messages.length === 0 ? (
        <EmptyState
          icon={MessageSquare}
          title={t`No messages yet.`}
          description={t`Messages posted in this channel will show here, read-only.`}
        />
      ) : null}
      {timeline.data !== undefined && messages.length > 0 ? (
        <div className="overflow-hidden rounded-lg border border-hairline bg-surface">
          {timeline.hasNextPage ? (
            <div className="flex justify-center border-b border-hairline bg-elevated px-4 py-2">
              <Button
                variant="outline"
                size="sm"
                disabled={timeline.isFetchingNextPage}
                onClick={() => void timeline.fetchNextPage()}
              >
                <Trans>Load older messages</Trans>
              </Button>
            </div>
          ) : null}
          <ol className="divide-y divide-hairline">
            {messages.map((message) => (
              <li key={message.id} className="flex gap-3 px-4 py-3">
                <Avatar className="size-8 rounded-md">
                  <AvatarFallback className="bg-tint rounded-md">
                    {initials(message.author.name)}
                  </AvatarFallback>
                </Avatar>
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <span className="text-base font-semibold text-fg-strong">
                      {message.author.name}
                    </span>
                    <time
                      className="text-xs text-fg-muted"
                      dateTime={new Date(message.createdAt).toISOString()}
                    >
                      {formatDateTime(new Date(message.createdAt))}
                    </time>
                  </div>
                  {message.deletedAt === null ? (
                    <p className="text-base break-words whitespace-pre-wrap text-fg">
                      {message.bodyText}
                    </p>
                  ) : (
                    <p className="text-sm text-fg-muted italic">
                      <Trans>Message deleted</Trans>
                    </p>
                  )}
                </div>
              </li>
            ))}
          </ol>
        </div>
      ) : null}
    </PageBody>
  )
}
