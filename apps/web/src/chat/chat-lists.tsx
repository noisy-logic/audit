/**
 * Threads (the ones the person follows, unread first) and Saved (messages kept for later), each a
 * list whose rows open the message in its thread and carry the message's menu.
 */
import type { Message } from "@audit/domain/chat/schema"
import { Avatar } from "@audit/kit/avatar"
import { Badge } from "@audit/kit/badge"
import { EmptyState, ErrorState } from "@audit/kit/empty"
import { ContextMenu, type MenuEntry } from "@audit/kit/menu"
import { Breadcrumbs, PageHeader } from "@audit/kit/page"
import { SkeletonText } from "@audit/kit/skeleton"
import { entityActions } from "@audit/web-core/actions/entity"
import { formatDateTime, formatFullDateTime, formatTime } from "@audit/web-core/time"
import { channelTitle } from "@audit/web-core/chat/channel-title"
import { isRoom } from "@audit/web-core/chat/model"
import { savedQuery, threadsQuery } from "@audit/web-core/chat/queries"
import { IconButton } from "@audit/kit/button"
import BookmarkX from "lucide-solid/icons/bookmark-x"
import { t } from "@lingui/core/macro"
import { useQuery } from "@tanstack/solid-query"
import { Link } from "@tanstack/solid-router"
import Bookmark from "lucide-solid/icons/bookmark"
import MessageSquare from "lucide-solid/icons/message-square"
import MessagesSquare from "lucide-solid/icons/messages-square"
import { For, Show, type JSX } from "solid-js"
import { actionEntries } from "../actions/entity-menu.tsx"
import { RichTextGroup, RichTextScopeContext, RichTextView } from "../editor/index.ts"
import { usePageTitle } from "../shell/page-title.ts"
import { useTopBar } from "../shell/top-bar.tsx"
import { useActionContext, useChannels, useMe } from "./chat-data.ts"

/**
 * The page around a list: "Chat / Threads" in the top bar, the compact header of the other list
 * pages (My tasks, the board), and Back to Chat on phones, where the top bar holds the title.
 */
const ListPage = (props: { title: string; count?: number; children: JSX.Element }) => {
  usePageTitle(() => props.title)
  useTopBar({
    crumbs: () => (
      <Breadcrumbs
        label={t`Breadcrumb`}
        type={{ label: t`Chat`, href: "/chat", icon: MessagesSquare }}
        object={props.title}
      />
    ),
    phone: { title: props.title, back: { label: t`Chat`, href: "/chat" } },
  })
  return (
    <div class="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div class="@container w-full max-w-page px-4 py-3 md:px-8 lg:px-10">
        <PageHeader size="compact" phoneTitle={false} title={props.title} count={props.count} />
        <div class="mt-3">{props.children}</div>
      </div>
    </div>
  )
}

const useMessageActions = () => {
  const context = useActionContext()
  const me = useMe()
  return (message: Message) =>
    entityActions(
      context,
      { kind: "message", message, channelId: message.channelId, canPin: false },
      { me: me() },
    )
}

const useMessageMenu = () => {
  const actions = useMessageActions()
  return (message: Message): ReadonlyArray<MenuEntry> => actionEntries(actions(message))
}

export const ThreadsPage = () => {
  const threads = useQuery(() => threadsQuery)
  const menu = useMessageMenu()
  let menuFor: Message | undefined
  return (
    <ListPage title={t`Threads`} count={threads.data?.length}>
      <Show
        when={!threads.isError}
        fallback={
          <ErrorState title={t`Threads didn’t load`} onRetry={() => void threads.refetch()} />
        }
      >
        <Show when={threads.data} fallback={<SkeletonText lines={6} />}>
          {(list) => (
            <Show
              when={list().length > 0}
              fallback={
                <EmptyState
                  icon={MessageSquare}
                  title={t`No threads yet`}
                  description={t`Threads you start or reply in are followed, and gather here.`}
                />
              }
            >
              <ContextMenu
                label={t`Message actions`}
                entries={menuFor === undefined ? [] : menu(menuFor)}
                accepts={(target) => {
                  const id = target.closest("[data-root-id]")?.getAttribute("data-root-id")
                  menuFor = list().find((thread) => thread.root.id === id)?.root
                  return menuFor !== undefined
                }}
              >
                <RichTextScopeContext.Provider
                  value={{ docId: null, within: null, canResolve: false }}
                >
                  <ul class="flex flex-col divide-y divide-hairline">
                    <For each={list()}>
                      {(thread) => (
                        <li data-root-id={thread.root.id}>
                          <Link
                            to="/c/$channelId/t/$threadId"
                            params={{ channelId: thread.root.channelId, threadId: thread.root.id }}
                            class="flex gap-3 rounded-lg px-3 py-3 hover:bg-tint focus-inset"
                          >
                            <Avatar name={thread.root.author.name} size="sm" decorative />
                            <span class="flex min-w-0 flex-1 flex-col gap-0.5">
                              <span class="flex items-baseline gap-2 text-xs text-fg-subtle">
                                <span class="font-medium text-fg-strong">
                                  #{thread.channelName}
                                </span>
                                <span>{thread.root.author.name}</span>
                                <Show when={thread.lastReplyAt}>
                                  {(at) => <span>{t`Last reply ${formatTime(at())}`}</span>}
                                </Show>
                              </span>
                              <Show
                                when={thread.root.deletedAt === null}
                                fallback={
                                  <span class="text-sm text-fg-subtle italic">{t`This message was deleted.`}</span>
                                }
                              >
                                <span class="line-clamp-2 text-sm text-fg" dir="auto">
                                  {thread.root.bodyText}
                                </span>
                              </Show>
                              <span class="text-xs text-fg-subtle">
                                {thread.root.replyCount === 1
                                  ? t`1 reply`
                                  : t`${thread.root.replyCount} replies`}
                              </span>
                            </span>
                            <Show when={thread.unreadReplies > 0}>
                              <Badge tone="info" class="shrink-0 self-center">
                                {t`${thread.unreadReplies} new`}
                              </Badge>
                            </Show>
                          </Link>
                        </li>
                      )}
                    </For>
                  </ul>
                </RichTextScopeContext.Provider>
              </ContextMenu>
            </Show>
          )}
        </Show>
      </Show>
    </ListPage>
  )
}

export const SavedPage = () => {
  const saved = useQuery(() => savedQuery)
  const menu = useMessageMenu()
  const actions = useMessageActions()
  const channels = useChannels()
  /** `#design`, or the people of a direct conversation; nothing for one the person left. */
  const placeOf = (message: Message) => {
    const channel = channels.data?.find((candidate) => candidate.id === message.channelId)
    if (channel === undefined) return undefined
    return isRoom(channel) ? `#${channel.name}` : channelTitle(channel)
  }
  let menuFor: Message | undefined
  return (
    <ListPage title={t`Saved`} count={saved.data?.length}>
      <Show
        when={!saved.isError}
        fallback={
          <ErrorState title={t`Saved messages didn’t load`} onRetry={() => void saved.refetch()} />
        }
      >
        <Show when={saved.data} fallback={<SkeletonText lines={6} />}>
          {(list) => (
            <Show
              when={list().length > 0}
              fallback={
                <EmptyState
                  icon={Bookmark}
                  title={t`Nothing saved`}
                  description={t`Save a message from its menu to find it here later.`}
                />
              }
            >
              <ContextMenu
                label={t`Message actions`}
                entries={menuFor === undefined ? [] : menu(menuFor)}
                accepts={(target) => {
                  const id = target.closest("[data-message-id]")?.getAttribute("data-message-id")
                  menuFor = list().find((message) => message.id === id)
                  return menuFor !== undefined
                }}
              >
                <RichTextScopeContext.Provider
                  value={{ docId: null, within: null, canResolve: false }}
                >
                  <RichTextGroup>
                    <div class="flex flex-col divide-y divide-hairline">
                      <For each={list()}>
                        {(message) => (
                          <article
                            data-message-id={message.id}
                            aria-label={`${message.author.name}, ${formatFullDateTime(message.createdAt)}`}
                            class="relative flex gap-3 rounded-lg px-3 py-3 hover:bg-tint has-focus-visible:bg-tint"
                          >
                            <Avatar name={message.author.name} size="sm" decorative />
                            <div class="min-w-0 flex-1">
                              <p class="flex min-w-0 flex-wrap items-baseline gap-x-2 pe-10 text-xs text-fg-subtle">
                                <Show when={placeOf(message)}>
                                  {(place) => (
                                    <span class="font-medium text-fg-strong" dir="auto">
                                      {place()}
                                    </span>
                                  )}
                                </Show>
                                <span class="font-semibold text-fg-strong">
                                  {message.author.name}
                                </span>
                                <time
                                  dateTime={new Date(message.createdAt).toISOString()}
                                  class="whitespace-nowrap"
                                >
                                  {formatDateTime(message.createdAt)}
                                </time>
                              </p>
                              <div class="text-sm" dir="auto">
                                <RichTextView doc={message.body} variant="compact" />
                              </div>
                              <Link
                                to="/c/$channelId/t/$threadId"
                                params={{
                                  channelId: message.channelId,
                                  threadId: message.threadRootId ?? message.id,
                                }}
                                class="text-xs font-medium text-link after:absolute after:inset-0"
                              >
                                {t`Open in conversation`}
                              </Link>
                            </div>
                            {/* Above the link's cover, which takes the rest of the row. */}
                            <IconButton
                              icon={BookmarkX}
                              size="sm"
                              label={t`Remove from saved`}
                              class="absolute end-2 top-2 z-10"
                              // The message's own Save action, as in its menu: it says so and
                              // asks the list again.
                              onClick={() =>
                                actions(message)
                                  .flat()
                                  .find((action) => action.id === "save")
                                  ?.run?.()
                              }
                            />
                          </article>
                        )}
                      </For>
                    </div>
                  </RichTextGroup>
                </RichTextScopeContext.Provider>
              </ContextMenu>
            </Show>
          )}
        </Show>
      </Show>
    </ListPage>
  )
}
