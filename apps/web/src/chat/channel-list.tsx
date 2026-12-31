/**
 * The conversations beside every chat page (the page itself on phones): Threads and Saved, then
 * starred conversations, channels and direct messages, each with its unread and mention counts, a
 * mark for an unsent draft and one for a muted conversation.
 */
import type { ChannelSummary } from "@audit/domain/chat/schema"
import { Avatar } from "@audit/kit/avatar"
import { Badge } from "@audit/kit/badge"
import { IconButton } from "@audit/kit/button"
import { SearchField } from "@audit/kit/field"
import { ContextMenu, type MenuEntry } from "@audit/kit/menu"
import { cx, navIcon, navRow } from "@audit/kit/recipes.ts"
import { Skeleton } from "@audit/kit/skeleton"
import { entityActions } from "@audit/web-core/actions/entity"
import { channelTitle } from "@audit/web-core/chat/channel-title"
import { draftsVersion, hasDraft } from "@audit/web-core/chat/drafts"
import { filterChannels, isMuted, isRoom } from "@audit/web-core/chat/model"
import { unreadThreadRepliesQuery } from "@audit/web-core/chat/queries"
import { setStarred, starredChannels } from "@audit/web-core/chat/starred"
import { subscribeScopes } from "@audit/web-core/realtime/scopes"
import { t } from "@lingui/core/macro"
import { useQuery } from "@tanstack/solid-query"
import { Link, useRouterState } from "@tanstack/solid-router"
import BellOff from "lucide-solid/icons/bell-off"
import Bookmark from "lucide-solid/icons/bookmark"
import Compass from "lucide-solid/icons/compass"
import FolderKanban from "lucide-solid/icons/folder-kanban"
import Hash from "lucide-solid/icons/hash"
import Lock from "lucide-solid/icons/lock"
import MessageSquare from "lucide-solid/icons/message-square"
import PenLine from "lucide-solid/icons/pen-line"
import Plus from "lucide-solid/icons/plus"
import SquarePen from "lucide-solid/icons/square-pen"
import Star from "lucide-solid/icons/star"
import { createEffect, createMemo, createSignal, For, onCleanup, Show, type JSX } from "solid-js"
import { actionEntries } from "../actions/entity-menu.tsx"
import { fromStore } from "../lib/reactive.ts"
import { useActionContext, useChannels, useMe } from "./chat-data.ts"
import { BrowseChannelsDialog, NewChannelDialog, NewMessageDialog } from "./chat-dialogs.tsx"

const count = (value: number) => (value > 99 ? "99+" : String(value))

const ChannelGlyph = (props: { channel: ChannelSummary }) => (
  <Show
    when={isRoom(props.channel)}
    fallback={
      <Avatar name={props.channel.people[0]?.name ?? "?"} size="xs" decorative class="shrink-0" />
    }
  >
    <span class={navIcon} aria-hidden="true">
      {props.channel.kind === "private" ? (
        <Lock size={16} />
      ) : props.channel.projectId !== null ? (
        <FolderKanban size={16} />
      ) : (
        <Hash size={16} />
      )}
    </span>
  </Show>
)

const ChannelRow = (props: { channel: ChannelSummary; current: boolean; draft: boolean }) => {
  const muted = () => isMuted(props.channel)
  const unread = () => props.channel.unread > 0 && !muted()
  const title = () => (isRoom(props.channel) ? props.channel.name : channelTitle(props.channel))
  let link: HTMLAnchorElement | undefined
  // The open conversation's row is in view, also one just made or opened from elsewhere.
  createEffect(() => {
    if (props.current) link?.scrollIntoView({ block: "nearest" })
  })
  return (
    <li>
      <Link
        ref={(element: HTMLAnchorElement) => (link = element)}
        to="/c/$channelId"
        params={{ channelId: props.channel.id }}
        data-channel-id={props.channel.id}
        aria-current={props.current ? "page" : undefined}
        class={cx(
          navRow,
          "gap-2.5",
          unread() ? "font-semibold text-fg-strong" : "",
          muted() && "text-fg-subtle",
        )}
      >
        <ChannelGlyph channel={props.channel} />
        <span class="min-w-0 flex-1 truncate" title={channelTitle(props.channel)}>
          {title()}
        </span>
        <Show when={props.draft && !props.current}>
          <PenLine size={14} class="shrink-0 text-fg-subtle" aria-label={t`Draft`} />
        </Show>
        <Show when={muted()}>
          <BellOff size={14} class="shrink-0 text-fg-subtle" aria-label={t`Muted`} />
        </Show>
        <Show
          when={props.channel.mentions > 0}
          fallback={
            <Show when={unread()}>
              <Badge class="shrink-0 tabular-nums">
                <span aria-hidden="true">{count(props.channel.unread)}</span>
                <span class="sr-only">{t`${props.channel.unread} unread`}</span>
              </Badge>
            </Show>
          }
        >
          <Badge tone="danger" class="shrink-0 tabular-nums">
            <span aria-hidden="true">@{count(props.channel.mentions)}</span>
            <span class="sr-only">{t`${props.channel.mentions} mentions`}</span>
          </Badge>
        </Show>
      </Link>
    </li>
  )
}

const Section = (props: {
  id: string
  title: string
  actions?: JSX.Element
  children: JSX.Element
}) => (
  <section aria-labelledby={props.id} class="flex flex-col gap-0.5">
    <div class="flex h-8 items-center gap-1 ps-3 pe-1">
      <h2 id={props.id} class="min-w-0 flex-1 truncate text-sm font-medium text-fg-subtle">
        {props.title}
      </h2>
      {props.actions}
    </div>
    <ul class="flex flex-col gap-0.5">{props.children}</ul>
  </section>
)

/** The conversation list; `onNewChannel` and its siblings open the dialogs it holds. */
export const ChannelList = (props: { class?: string }) => {
  const channels = useChannels()
  const me = useMe()
  const context = useActionContext()
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const currentId = () => /^\/c\/([^/]+)/.exec(pathname())?.[1]
  const stars = fromStore(starredChannels)
  const drafts = fromStore(draftsVersion)
  const threadsUnread = useQuery(() => unreadThreadRepliesQuery)
  const [filter, setFilter] = createSignal("")
  const [dialog, setDialog] = createSignal<"channel" | "browse" | "message">()

  const live = createMemo(() =>
    (channels.data ?? []).filter((channel) => channel.archivedAt === null),
  )
  // Every conversation's changes, so its counts follow without opening it.
  createEffect(() => {
    const stop = subscribeScopes(live().map((channel) => `channel:${channel.id}`))
    onCleanup(stop)
  })
  const shown = createMemo(() => filterChannels(live(), filter()))
  const starred = createMemo(() => {
    const ids = new Set(stars())
    return shown().filter((channel) => ids.has(channel.id))
  })
  const rest = createMemo(() => {
    const ids = new Set(stars())
    return shown().filter((channel) => !ids.has(channel.id))
  })
  const rooms = () => rest().filter(isRoom)
  const direct = () => rest().filter((channel) => !isRoom(channel))
  const draftOf = (channel: ChannelSummary) => {
    drafts()
    return hasDraft(`channel:${channel.id}`)
  }

  let menuFor: ChannelSummary | undefined
  const menu = (): ReadonlyArray<MenuEntry> => {
    const channel = menuFor
    if (channel === undefined) return []
    const isStarred = stars().includes(channel.id)
    return [
      {
        label: isStarred ? t`Unstar` : t`Star`,
        icon: Star,
        onSelect: () => setStarred(channel.id, !isStarred),
      },
      { type: "separator" },
      ...actionEntries(
        entityActions(context, { kind: "channel", channel }, { me: me() }),
        (action) => action.id !== "settings",
      ),
    ]
  }

  const rows = (list: ReadonlyArray<ChannelSummary>) => (
    <For each={list}>
      {(channel) => (
        <ChannelRow
          channel={channel}
          current={channel.id === currentId()}
          draft={draftOf(channel)}
        />
      )}
    </For>
  )

  return (
    <nav aria-label={t`Conversations`} class={cx("flex min-h-0 flex-col", props.class)}>
      <div class="flex shrink-0 items-center gap-1 px-3 pt-3 pb-2">
        <SearchField
          class="min-w-0 flex-1"
          size="sm"
          value={filter()}
          onValueChange={setFilter}
          placeholder={t`Filter conversations`}
          aria-label={t`Filter conversations`}
        />
        <IconButton icon={SquarePen} label={t`New message`} onClick={() => setDialog("message")} />
      </div>
      <ContextMenu
        label={t`Conversation actions`}
        entries={menu()}
        accepts={(target) => {
          const id = target.closest("[data-channel-id]")?.getAttribute("data-channel-id")
          menuFor = live().find((channel) => channel.id === id)
          return menuFor !== undefined
        }}
        class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-2 pb-4"
      >
        <ul class="flex flex-col gap-0.5">
          <li>
            <Link to="/threads" class={navRow} activeProps={{ "aria-current": "page" }}>
              <MessageSquare size={16} class={navIcon} aria-hidden="true" />
              <span class="min-w-0 flex-1 truncate">{t`Threads`}</span>
              <Show when={!threadsUnread.isPending && (threadsUnread.data ?? 0) > 0}>
                <Badge class="tabular-nums">
                  <span aria-hidden="true">{count(threadsUnread.data ?? 0)}</span>
                  <span class="sr-only">{t`${threadsUnread.data ?? 0} unread replies`}</span>
                </Badge>
              </Show>
            </Link>
          </li>
          <li>
            <Link to="/saved" class={navRow} activeProps={{ "aria-current": "page" }}>
              <Bookmark size={16} class={navIcon} aria-hidden="true" />
              <span class="min-w-0 flex-1 truncate">{t`Saved`}</span>
            </Link>
          </li>
        </ul>
        <Show when={channels.isPending}>
          <div class="flex flex-col gap-2 px-3" aria-hidden="true">
            <Skeleton class="h-4 w-3/4" />
            <Skeleton class="h-4 w-1/2" />
            <Skeleton class="h-4 w-2/3" />
          </div>
        </Show>
        <Show when={starred().length > 0}>
          <Section id="chat-starred" title={t`Starred`}>
            {rows(starred())}
          </Section>
        </Show>
        <Section
          id="chat-channels"
          title={t`Channels`}
          actions={
            <>
              <IconButton
                icon={Compass}
                size="sm"
                label={t`Browse channels`}
                onClick={() => setDialog("browse")}
              />
              <IconButton
                icon={Plus}
                size="sm"
                label={t`New channel`}
                onClick={() => setDialog("channel")}
              />
            </>
          }
        >
          {rows(rooms())}
          {/* A new member is in no channel yet: where to find them. */}
          <Show when={!channels.isPending && filter().trim() === "" && !live().some(isRoom)}>
            <li class="px-3 py-1 text-sm text-fg-subtle">
              {t`You are in no channel yet.`}{" "}
              <button
                type="button"
                class="font-medium text-link hover:underline"
                onClick={() => setDialog("browse")}
              >
                {t`Find one to join`}
              </button>
            </li>
          </Show>
        </Section>
        <Section
          id="chat-direct"
          title={t`Direct messages`}
          actions={
            <IconButton
              icon={Plus}
              size="sm"
              label={t`New direct message`}
              onClick={() => setDialog("message")}
            />
          }
        >
          {rows(direct())}
        </Section>
        <Show when={filter().trim() !== "" && shown().length === 0}>
          <p class="px-3 text-sm text-fg-subtle">{t`No conversation matches “${filter().trim()}”.`}</p>
        </Show>
      </ContextMenu>
      <NewChannelDialog
        open={dialog() === "channel"}
        onOpenChange={(open) => setDialog(open ? "channel" : undefined)}
      />
      <BrowseChannelsDialog
        open={dialog() === "browse"}
        onOpenChange={(open) => setDialog(open ? "browse" : undefined)}
      />
      <NewMessageDialog
        open={dialog() === "message"}
        onOpenChange={(open) => setDialog(open ? "message" : undefined)}
        meId={me()?.userId ?? ""}
      />
    </nav>
  )
}
