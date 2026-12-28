import { channelsQuery, chatUnreadCountQuery } from "@audit/web-core/chat/queries"
import type { NavEntry } from "@audit/web-core/navigation"
import { notificationUnreadCountQuery } from "@audit/web-core/queries"
import { subscribeScopes } from "@audit/web-core/realtime/scopes"
import { plural, t } from "@lingui/core/macro"
import { useQuery } from "@tanstack/solid-query"
import { useRouterState } from "@tanstack/solid-router"
import { type Accessor, createEffect, createMemo, from, type JSX, onCleanup, Show } from "solid-js"
import { createIdleStart } from "../lib/reactive.ts"

type BadgeChildren = (count: Accessor<number>) => JSX.Element

/** A count as every badge shows it: up to 99, then "99+". */
export const badgeText = (count: number) => (count > 99 ? "99+" : String(count))

/** A count as it is heard: the number with what it counts. */
export const badgeLabel = (entry: NavEntry, count: number) =>
  entry.badge === "inbox"
    ? plural(count, { one: "# unread notification", other: "# unread notifications" })
    : t`${count} unread`

/**
 * The messages unread in chat. In chat the channel list knows each conversation's unread and
 * follows them all; elsewhere the count's own answer names the channels to follow, from when the
 * browser is idle.
 */
const ChatBadge = (props: { children: BadgeChildren }) => {
  const inChat = useRouterState({
    select: (state) => state.matches.some((match) => match.routeId === "/_app/_chat"),
  })
  const channels = useQuery(() => ({ ...channelsQuery, enabled: inChat() }))
  const chat = useQuery(() => ({ ...chatUnreadCountQuery, enabled: !inChat() }))
  const [idle] = createIdleStart()
  // The same channels answered again are the same scopes: no new connection for them.
  const followed = createMemo(() =>
    !inChat() && idle() && !chat.isPending
      ? (chat.data?.channels ?? []).map((id) => `channel:${id}`).join(" ")
      : "",
  )
  createEffect(() => {
    const scopes = followed()
    if (scopes !== "") onCleanup(subscribeScopes(scopes.split(" ")))
  })
  // `isPending` first: a count read before it is in suspends the boundary above the whole shell.
  return props.children(() =>
    inChat()
      ? channels.isPending
        ? 0
        : (channels.data ?? []).reduce((sum, channel) => sum + channel.unread, 0)
      : chat.isPending
        ? 0
        : (chat.data?.unread ?? 0),
  )
}

/**
 * The count an entry shows: the inbox's unread, the messages unread in chat, or what an installed
 * component keeps. The count goes to `children` as an accessor: a component's body runs
 * untracked, so a number read here would be the first one forever.
 */
export const EntryBadge = (props: { entry: NavEntry; children: BadgeChildren }) => (
  // Only Chat's count reads the address.
  <Show
    when={props.entry.badge === "chat"}
    fallback={<OwnBadge entry={props.entry} children={props.children} />}
  >
    <ChatBadge children={props.children} />
  </Show>
)

/** The inbox's unread, or what an installed component keeps. */
const OwnBadge = (props: { entry: NavEntry; children: BadgeChildren }) => {
  const unread = useQuery(() => ({
    ...notificationUnreadCountQuery,
    enabled: props.entry.badge === "inbox",
  }))
  const live = props.entry.liveBadge
  const liveCount =
    live === undefined
      ? () => 0
      : from<number>((set) => {
          set(live.count())
          return live.subscribe(() => set(live.count()))
        })
  return props.children(() =>
    // `isPending` first: a count read before it is in suspends the boundary above the whole shell.
    props.entry.badge === "inbox"
      ? unread.isPending
        ? 0
        : (unread.data ?? 0)
      : (liveCount() ?? 0),
  )
}
