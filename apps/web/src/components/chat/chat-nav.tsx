import { useRef, useState, type ReactNode } from "react"
import { Trans, useLingui } from "@lingui/react/macro"
import { useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import {
  BellOff,
  Bookmark,
  ChevronRight,
  Compass,
  Hash,
  Lock,
  MessageSquare,
  Pencil,
  Plus,
  Search,
  SquarePen,
  Users,
  X,
} from "lucide-react"
import type { ChannelSummary } from "@audit/domain/chat/schema"
import { Avatar, AvatarFallback } from "@audit/ui/avatar.tsx"
import { Button } from "@audit/ui/button.tsx"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@audit/ui/collapsible.tsx"
import { Input } from "@audit/ui/input.tsx"
import { Skeleton } from "@audit/ui/skeleton.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "@audit/ui/tooltip.tsx"
import { EntityContextMenu } from "../actions/entity-menu.tsx"
import { channelsQuery, threadsQuery } from "../../lib/chat.ts"
import { useRealtimeScopes } from "../../lib/realtime.ts"
import { initials } from "../shell/path.ts"
import { ErrorMessage } from "../feedback.tsx"
import { BrowseChannelsDialog, CreateChannelDialog, NewDmDialog } from "./dialogs.tsx"
import { channelTitle } from "./channel-title.ts"
import { chatUnreadTotal, filterChannels, isMuted, isRoom } from "./chat-model.ts"
import { PresenceDot, useOnline } from "./chat-presence.tsx"
import { useHasDraft } from "./drafts.ts"

const rowClass =
  "group/row flex h-8 min-w-0 items-center gap-2 rounded-md px-2 text-base text-fg-muted outline-none hover:bg-tint hover:text-fg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus max-md:h-11"
const activeRowClass = "bg-tint text-fg-strong"

/** Subscribes to every channel's realtime scope and sums the unread counts. */
export function useChatUnreadTotal(): number {
  const channels = useQuery(channelsQuery)
  const all = channels.data ?? []
  useRealtimeScopes(all.map((channel) => `channel:${channel.id}`))
  return chatUnreadTotal(all)
}

/** The leading mark of a row: `#` or a lock for rooms, the person (with presence) for DMs. */
function ChannelGlyph({ channel }: { readonly channel: ChannelSummary }) {
  const online = useOnline()
  if (channel.kind === "public") return <Hash className="size-4 shrink-0" aria-hidden />
  if (channel.kind === "private") return <Lock className="size-4 shrink-0" aria-hidden />
  const [person] = channel.people
  if (channel.kind === "group_dm" || person === undefined) {
    return (
      <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-recessed text-xs font-medium text-fg">
        {channel.people.length + 1}
      </span>
    )
  }
  return (
    <span className="relative shrink-0">
      <Avatar className="size-5">
        <AvatarFallback className="bg-tint text-[10px]">{initials(person.name)}</AvatarFallback>
      </Avatar>
      <PresenceDot
        online={online.has(person.id)}
        className="absolute -end-0.5 -bottom-0.5 ring-2 ring-elevated"
      />
    </span>
  )
}

function ChannelRow({ channel }: { readonly channel: ChannelSummary }) {
  const { t } = useLingui()
  const online = useOnline()
  const draft = useHasDraft(channel.id)
  const title = channelTitle(channel)
  const muted = isMuted(channel)
  // A muted channel still counts its unread messages, but does not call for attention.
  const unread = channel.unread > 0 && !muted
  const [person] = channel.people
  const present = channel.kind === "dm" && person !== undefined && online.has(person.id)
  return (
    <li>
      <EntityContextMenu target={{ kind: "channel", channel }}>
        <Link
          to="/c/$channelId"
          params={{ channelId: channel.id }}
          className={`${rowClass}${unread || channel.mentions > 0 ? " font-semibold text-fg-strong" : ""}`}
          activeProps={{ className: activeRowClass, "aria-current": "page" }}
          activeOptions={{ includeSearch: false }}
        >
          <ChannelGlyph channel={channel} />
          <span className="min-w-0 flex-1 truncate" title={title}>
            {channel.kind === "public" || channel.kind === "private" ? channel.name : title}
          </span>
          {present ? <span className="sr-only">{t`In chat now`}</span> : null}
          {channel.kind === "private" ? <span className="sr-only">{t`Private`}</span> : null}
          {draft ? (
            <Pencil className="size-3.5 shrink-0 text-fg-muted" aria-label={t`Draft`} />
          ) : null}
          {muted ? (
            <BellOff className="size-3.5 shrink-0 text-fg-muted" aria-label={t`Muted`} />
          ) : null}
          {channel.mentions > 0 ? (
            <span className="flex h-4.5 min-w-4.5 shrink-0 items-center justify-center rounded-full bg-accent px-1 text-xs font-semibold text-accent-fg">
              <span aria-hidden>{channel.mentions > 99 ? "99+" : channel.mentions}</span>
              <span className="sr-only">{t`${channel.mentions} mentions`}</span>
            </span>
          ) : channel.unread > 0 ? (
            <span
              className={`shrink-0 text-xs ${muted ? "text-fg-muted" : "font-semibold text-fg"}`}
            >
              <span aria-hidden>{channel.unread > 99 ? "99+" : channel.unread}</span>
              <span className="sr-only">{t`${channel.unread} unread messages`}</span>
            </span>
          ) : null}
        </Link>
      </EntityContextMenu>
    </li>
  )
}

const SECTIONS_KEY = "audit.chatSections"

const readClosedSections = (): ReadonlyArray<string> => {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(SECTIONS_KEY) ?? "[]")
    return Array.isArray(parsed) ? parsed.filter((id) => typeof id === "string") : []
  } catch {
    return []
  }
}

/** A titled, foldable group of rows with its own actions; the fold is remembered. */
function Section({
  id,
  title,
  actions,
  children,
}: {
  readonly id: string
  readonly title: string
  readonly actions: ReactNode
  readonly children: ReactNode
}) {
  const [open, setOpen] = useState(() => !readClosedSections().includes(id))
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  return (
    <Collapsible
      open={open}
      onOpenChange={(next) => {
        // Folding removes the rows; focus on one of them (a click that does not focus the
        // button, as in Safari, or a shortcut) would fall to the page, so it moves to the toggle.
        if (!next && panelRef.current?.contains(document.activeElement) === true) {
          triggerRef.current?.focus()
        }
        setOpen(next)
        const closed = readClosedSections().filter((other) => other !== id)
        try {
          localStorage.setItem(SECTIONS_KEY, JSON.stringify(next ? closed : [...closed, id]))
        } catch {
          // Storage unavailable: the fold lasts until reload.
        }
      }}
      render={<section aria-label={title} />}
    >
      <div className="flex items-center gap-1 pe-1">
        <CollapsibleTrigger
          ref={triggerRef}
          className="group/section flex h-7 min-w-0 flex-1 items-center gap-1 rounded-md px-2 text-start text-xs font-medium text-fg-muted outline-none hover:text-fg focus-visible:outline-2 focus-visible:outline-focus max-md:h-11"
        >
          <ChevronRight
            className="size-3.5 shrink-0 motion-safe:transition-transform group-data-panel-open/section:rotate-90"
            aria-hidden
          />
          <h2 className="truncate">{title}</h2>
        </CollapsibleTrigger>
        {actions}
      </div>
      <CollapsibleContent ref={panelRef}>{children}</CollapsibleContent>
    </Collapsible>
  )
}

function SectionAction({
  label,
  icon: Icon,
  onClick,
}: {
  readonly label: string
  readonly icon: typeof Plus
  readonly onClick: () => void
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            className="text-fg-muted"
            aria-label={label}
            onClick={onClick}
          />
        }
      >
        <Icon aria-hidden />
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

function SkeletonRows() {
  return (
    <div className="space-y-1 px-2 py-1" aria-hidden>
      {["w-28", "w-36", "w-24", "w-32"].map((width) => (
        <div key={width} className="flex h-8 items-center gap-2 max-md:h-11">
          <Skeleton className="size-4 rounded" />
          <Skeleton className={`h-3 ${width}`} />
        </div>
      ))}
    </div>
  )
}

interface ChatNavProps {
  readonly meId: string
  /** The list is the whole page (phones): its title is the page's `h1`. */
  readonly standalone?: boolean
  /** Leaves room at the end of the title row for a sheet's close button. */
  readonly closeGutter?: boolean
}

/** The channel list: filter, threads and saved, channels, and direct messages with presence. */
export function ChatNav({ meId, standalone = false, closeGutter = false }: ChatNavProps) {
  const { t } = useLingui()
  const channels = useQuery(channelsQuery)
  const threads = useQuery(threadsQuery)
  const [filter, setFilter] = useState("")
  const [creating, setCreating] = useState(false)
  const [browsing, setBrowsing] = useState(false)
  const [messaging, setMessaging] = useState(false)

  const all = channels.data ?? []
  useRealtimeScopes(all.map((channel) => `channel:${channel.id}`))
  const visible = filterChannels(all, filter)
  const rooms = visible.filter(isRoom)
  const direct = visible.filter((channel) => !isRoom(channel))
  const filtering = filter.trim() !== ""
  const unreadThreads = (threads.data ?? []).reduce((sum, thread) => sum + thread.unreadReplies, 0)

  return (
    <nav aria-label={t`Chat`} className="flex h-full min-h-0 flex-1 flex-col">
      {standalone ? (
        // Phones: the top bar above already shows "Chat", so the title is for screen readers.
        <h1 className="sr-only">
          <Trans>Chat</Trans>
        </h1>
      ) : (
        <div
          className={`flex h-12 shrink-0 items-center gap-2 border-b border-hairline ps-4 ${closeGutter ? "pe-14" : "pe-2"}`}
        >
          <h2 className="min-w-0 flex-1 truncate text-base font-semibold text-fg-strong">
            <Trans>Chat</Trans>
          </h2>
          <SectionAction
            label={t`New direct message`}
            icon={SquarePen}
            onClick={() => setMessaging(true)}
          />
        </div>
      )}

      <div className="flex shrink-0 items-center gap-1 px-2 pt-2 pb-1">
        <div className="relative min-w-0 flex-1">
          <Search
            className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-fg-muted"
            aria-hidden
          />
          <Input
            type="search"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && filter !== "") {
                event.preventDefault()
                setFilter("")
              }
            }}
            placeholder={t`Filter conversations`}
            aria-label={t`Filter conversations`}
            className="h-8 ps-8 max-md:h-11"
          />
        </div>
        {standalone ? (
          <SectionAction
            label={t`New direct message`}
            icon={SquarePen}
            onClick={() => setMessaging(true)}
          />
        ) : null}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        <ul className="space-y-px py-1">
          <li>
            <Link to="/threads" className={rowClass} activeProps={{ className: activeRowClass }}>
              <MessageSquare className="size-4 shrink-0" aria-hidden />
              <span className="min-w-0 flex-1 truncate">
                <Trans>Threads</Trans>
              </span>
              {unreadThreads > 0 ? (
                <span className="shrink-0 text-xs font-semibold text-fg">
                  <span aria-hidden>{unreadThreads > 99 ? "99+" : unreadThreads}</span>
                  <span className="sr-only">{t`${unreadThreads} unread replies`}</span>
                </span>
              ) : null}
            </Link>
          </li>
          <li>
            <Link to="/saved" className={rowClass} activeProps={{ className: activeRowClass }}>
              <Bookmark className="size-4 shrink-0" aria-hidden />
              <span className="min-w-0 flex-1 truncate">
                <Trans>Saved</Trans>
              </span>
            </Link>
          </li>
        </ul>

        {channels.isPending ? <SkeletonRows /> : null}
        {channels.isError ? (
          <ErrorMessage error={channels.error} size="sm" onRetry={() => void channels.refetch()} />
        ) : null}

        {channels.isSuccess && filtering && visible.length === 0 ? (
          <div className="space-y-2 px-2 py-4 text-sm text-fg-muted">
            <p>
              <Trans>No conversations match “{filter.trim()}”.</Trans>
            </p>
            <Button variant="outline" size="sm" onClick={() => setFilter("")}>
              <X aria-hidden />
              <Trans>Clear filter</Trans>
            </Button>
          </div>
        ) : null}

        {channels.isSuccess && !(filtering && rooms.length === 0) ? (
          <div className="mt-2">
            <Section
              id="channels"
              title={t`Channels`}
              actions={
                <>
                  <SectionAction
                    label={t`Browse channels`}
                    icon={Compass}
                    onClick={() => setBrowsing(true)}
                  />
                  <SectionAction
                    label={t`New channel`}
                    icon={Plus}
                    onClick={() => setCreating(true)}
                  />
                </>
              }
            >
              {rooms.length === 0 ? (
                <div className="space-y-2 px-2 py-2 text-sm text-fg-muted">
                  <p>
                    <Trans>
                      Channels are where your team talks about a topic. Join one or start your own.
                    </Trans>
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button variant="outline" size="sm" onClick={() => setBrowsing(true)}>
                      <Compass aria-hidden />
                      <Trans>Browse channels</Trans>
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => setCreating(true)}>
                      <Plus aria-hidden />
                      <Trans>Create channel</Trans>
                    </Button>
                  </div>
                </div>
              ) : (
                <ul className="space-y-px">
                  {rooms.map((channel) => (
                    <ChannelRow key={channel.id} channel={channel} />
                  ))}
                </ul>
              )}
            </Section>
          </div>
        ) : null}

        {channels.isSuccess && !(filtering && direct.length === 0) ? (
          <div className="mt-3">
            <Section
              id="direct"
              title={t`Direct messages`}
              actions={
                <SectionAction
                  label={t`New direct message`}
                  icon={Plus}
                  onClick={() => setMessaging(true)}
                />
              }
            >
              {direct.length === 0 ? (
                <div className="space-y-2 px-2 py-2 text-sm text-fg-muted">
                  <p>
                    <Trans>Message one person, or a small group, privately.</Trans>
                  </p>
                  <Button variant="outline" size="sm" onClick={() => setMessaging(true)}>
                    <Users aria-hidden />
                    <Trans>New message</Trans>
                  </Button>
                </div>
              ) : (
                <ul className="space-y-px">
                  {direct.map((channel) => (
                    <ChannelRow key={channel.id} channel={channel} />
                  ))}
                </ul>
              )}
            </Section>
          </div>
        ) : null}
      </div>

      <CreateChannelDialog open={creating} onOpenChange={setCreating} />
      <BrowseChannelsDialog open={browsing} onOpenChange={setBrowsing} />
      <NewDmDialog open={messaging} onOpenChange={setMessaging} meId={meId} />
    </nav>
  )
}
