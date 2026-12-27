import type { ReactNode } from "react"
import { plural } from "@lingui/core/macro"
import { Trans, useLingui } from "@lingui/react/macro"
import { useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { Bookmark, MessageSquare } from "lucide-react"
import type { Message, ThreadSummary } from "@audit/domain/chat/schema"
import { Avatar, AvatarFallback } from "@audit/ui/avatar.tsx"
import { Button } from "@audit/ui/button.tsx"
import { Skeleton } from "@audit/ui/skeleton.tsx"
import { EntityActionsButton, EntityContextMenu } from "../actions/entity-menu.tsx"
import { channelsQuery, savedQuery, threadsQuery } from "@audit/web-core/chat/queries"
import { messageHref } from "@audit/web-core/entity-links"
import { initials } from "@audit/web-core/path"
import { useTimeZone } from "../use-me.ts"
import { EmptyState, ErrorMessage } from "../feedback.tsx"
import { RichText } from "../rich-text/rich-text.tsx"
import { channelTitle } from "@audit/web-core/chat/channel-title"
import { formatMessageTime } from "@audit/web-core/chat/format-time"
import { useWideScreen } from "./use-wide-screen.ts"

/**
 * A Chat page that is not a conversation: 48 px header and a scrolling list. On phones the app's
 * header already shows Back to Chat and the page's name, so the heading is for screen readers only.
 */
function ChatPage({
  title,
  description,
  children,
}: {
  readonly title: string
  readonly description: string
  readonly children: ReactNode
}) {
  const wide = useWideScreen()
  return (
    <section aria-labelledby="chat-page-title" className="flex min-h-0 flex-1 flex-col bg-surface">
      {wide ? (
        <header className="flex h-12 shrink-0 items-center gap-1 border-b border-hairline ps-4 pe-2">
          <h1
            id="chat-page-title"
            className="truncate px-1.5 text-base font-semibold text-fg-strong"
          >
            {title}
          </h1>
          <p className="hidden min-w-0 flex-1 truncate border-s border-hairline ps-3 text-sm text-fg-muted lg:block">
            {description}
          </p>
        </header>
      ) : (
        <h1 id="chat-page-title" className="sr-only">
          {title}
        </h1>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl p-3 md:p-6">{children}</div>
      </div>
    </section>
  )
}

function ListSkeleton() {
  return (
    <div className="divide-y divide-hairline rounded-lg border border-hairline" aria-busy="true">
      {[0, 1, 2].map((key) => (
        <div key={key} className="flex gap-3 p-3">
          <Skeleton className="size-8 shrink-0 rounded-md" />
          <div className="flex-1 space-y-2 pt-1">
            <Skeleton className="h-3 w-40" />
            <Skeleton className="h-3 w-3/4" />
          </div>
        </div>
      ))}
    </div>
  )
}

/** Threads you follow, with unread reply counts. */
export function ThreadsView() {
  const { t, i18n } = useLingui()
  const timeZone = useTimeZone()
  const threads = useQuery(threadsQuery)
  return (
    <ChatPage title={t`Threads`} description={t`Threads you follow, newest reply first.`}>
      {threads.isPending ? <ListSkeleton /> : null}
      {threads.isError ? (
        <ErrorMessage error={threads.error} onRetry={() => void threads.refetch()} />
      ) : null}
      {threads.data?.length === 0 ? (
        <EmptyState
          icon={MessageSquare}
          title={t`You are not following any threads yet.`}
          description={t`Reply in a thread, or choose Follow in one, and it shows up here with its new replies.`}
          action={
            <Button variant="outline" render={<Link to="/chat" />}>
              <Trans>Open chat</Trans>
            </Button>
          }
        />
      ) : null}
      {threads.data !== undefined && threads.data.length > 0 ? (
        <ul className="divide-y divide-hairline overflow-hidden rounded-lg border border-hairline">
          {threads.data.map((thread: ThreadSummary) => (
            <li key={thread.root.id}>
              {/* The root message's menu: Save, Copy text, Copy link and, for your own, Edit. */}
              <EntityContextMenu
                target={{
                  kind: "message",
                  message: thread.root,
                  channelId: thread.root.channelId,
                  canPin: false,
                }}
              >
                <Link
                  to={messageHref(thread.root.channelId, thread.root.id)}
                  className="flex gap-3 p-3 hover:bg-elevated focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus"
                >
                  <Avatar className="size-8">
                    <AvatarFallback className="bg-tint">
                      {initials(thread.root.author.name)}
                    </AvatarFallback>
                  </Avatar>
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-2 text-xs text-fg-muted">
                      <span className="min-w-0 truncate">
                        <span className="font-medium text-fg">{thread.root.author.name}</span>
                        {" · "}#{thread.channelName}
                      </span>
                      {thread.unreadReplies > 0 ? (
                        <span className="ms-auto shrink-0 rounded-full bg-accent px-1.5 text-xs font-semibold text-accent-fg">
                          <span aria-hidden>{thread.unreadReplies}</span>
                          <span className="sr-only">
                            {plural(thread.unreadReplies, {
                              one: "# unread reply",
                              other: "# unread replies",
                            })}
                          </span>
                        </span>
                      ) : null}
                    </div>
                    {thread.root.deletedAt === null ? (
                      <p className="line-clamp-2 text-base text-fg">{thread.root.bodyText}</p>
                    ) : (
                      <p className="text-sm text-fg-muted italic">
                        <Trans>This message was deleted.</Trans>
                      </p>
                    )}
                    <p className="flex items-center gap-1.5 text-xs text-fg-muted">
                      <MessageSquare className="size-3" aria-hidden />
                      {plural(thread.root.replyCount, { one: "# reply", other: "# replies" })}
                      {thread.lastReplyAt === null ? null : (
                        <time dateTime={new Date(thread.lastReplyAt).toISOString()}>
                          {" · "}
                          {t`Last reply ${formatMessageTime(thread.lastReplyAt, i18n.locale, "short", timeZone)}`}
                        </time>
                      )}
                    </p>
                  </div>
                </Link>
              </EntityContextMenu>
            </li>
          ))}
        </ul>
      ) : null}
    </ChatPage>
  )
}

/** Messages saved by you, newest first. */
export function SavedView() {
  const { t, i18n } = useLingui()
  const timeZone = useTimeZone()
  const saved = useQuery(savedQuery)
  const channels = useQuery(channelsQuery)
  const titles = new Map(
    (channels.data ?? []).map((channel) => [channel.id, channelTitle(channel)]),
  )
  return (
    <ChatPage title={t`Saved messages`} description={t`Messages you saved to come back to.`}>
      {saved.isPending ? <ListSkeleton /> : null}
      {saved.isError ? (
        <ErrorMessage error={saved.error} onRetry={() => void saved.refetch()} />
      ) : null}
      {saved.data?.length === 0 ? (
        <EmptyState
          icon={Bookmark}
          title={t`Save a message to find it here later.`}
          description={t`Choose Save in a message’s menu. Only you see what you saved.`}
          action={
            <Button variant="outline" render={<Link to="/chat" />}>
              <Trans>Open chat</Trans>
            </Button>
          }
        />
      ) : null}
      {saved.data !== undefined && saved.data.length > 0 ? (
        <ul className="divide-y divide-hairline rounded-lg border border-hairline">
          {saved.data.map((message: Message) => {
            const target = {
              kind: "message" as const,
              message,
              channelId: message.channelId,
              canPin: false,
            }
            return (
              <li key={message.id}>
                <EntityContextMenu target={target}>
                  <article aria-label={t`Message`} className="flex gap-3 p-3">
                    <Avatar className="size-8">
                      <AvatarFallback className="bg-tint">
                        {initials(message.author.name)}
                      </AvatarFallback>
                    </Avatar>
                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 items-baseline gap-2">
                        <span className="truncate text-base font-semibold text-fg-strong">
                          {message.author.name}
                        </span>
                        <time
                          className="shrink-0 text-xs text-fg-muted"
                          dateTime={new Date(message.createdAt).toISOString()}
                          title={formatMessageTime(
                            message.createdAt,
                            i18n.locale,
                            "full",
                            timeZone,
                          )}
                        >
                          {formatMessageTime(message.createdAt, i18n.locale, "full", timeZone)}
                        </time>
                      </div>
                      <div className="text-base text-fg">
                        <RichText doc={message.body} variant="compact" />
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1">
                        <Button
                          variant="ghost"
                          size="xs"
                          className="-ms-1.5 text-fg-muted"
                          render={
                            <Link to="/c/$channelId" params={{ channelId: message.channelId }} />
                          }
                        >
                          {titles.get(message.channelId) ?? t`Open conversation`}
                        </Button>
                        <Button
                          variant="ghost"
                          size="xs"
                          className="text-fg-muted"
                          render={<Link to={messageHref(message.channelId, message.id)} />}
                        >
                          <MessageSquare aria-hidden />
                          <Trans>Open thread</Trans>
                        </Button>
                      </div>
                    </div>
                    <EntityActionsButton
                      target={target}
                      label={t`Message actions`}
                      size="icon-sm"
                    />
                  </article>
                </EntityContextMenu>
              </li>
            )
          })}
        </ul>
      ) : null}
    </ChatPage>
  )
}
