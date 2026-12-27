import { useState, type ReactNode } from "react"
import { Trans, useLingui } from "@lingui/react/macro"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link, useNavigate } from "@tanstack/react-router"
import { ArrowLeft, MessageSquare, Pin, Settings, Users, X } from "lucide-react"
import type { ChannelHeader, Message } from "@audit/domain/chat/schema"
import type { ChannelId } from "@audit/domain/ids"
import { Avatar, AvatarFallback } from "@audit/ui/avatar.tsx"
import { Badge } from "@audit/ui/badge.tsx"
import { Button } from "@audit/ui/button.tsx"
import { Skeleton } from "@audit/ui/skeleton.tsx"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@audit/ui/tabs.tsx"
import { callApi } from "@audit/web-core/api"
import { channelQuery, chatKeys, pinsQuery } from "@audit/web-core/chat/queries"
import { initials } from "@audit/web-core/path"
import { useTimeZone } from "../use-me.ts"
import { EmptyState, ErrorMessage } from "../feedback.tsx"
import { RichText } from "../rich-text/rich-text.tsx"
import { channelTitle } from "@audit/web-core/chat/channel-title"
import { PresenceDot, useOnline } from "./chat-presence.tsx"
import { ChannelSettingsDialog } from "./dialogs.tsx"
import { formatMessageTime } from "@audit/web-core/chat/format-time"
import { useWideScreen } from "./use-wide-screen.ts"

import { DETAILS_TABS, type DetailsTab } from "@audit/web-core/chat/model"

/** The header of a side pane: Back on phones, Close beside the conversation. */
export function SidePaneHeader({
  title,
  subtitle,
  channelId,
  backLabel,
  closeLabel,
  actions,
}: {
  readonly title: string
  readonly subtitle?: string | undefined
  readonly channelId: ChannelId
  readonly backLabel: string
  readonly closeLabel: string
  readonly actions?: ReactNode
}) {
  const wide = useWideScreen()
  return (
    <header className="flex h-12 shrink-0 items-center gap-1 border-b border-hairline ps-2 pe-2 md:ps-4">
      {wide ? null : (
        <Button
          variant="ghost"
          size="icon"
          aria-label={backLabel}
          render={<Link to="/c/$channelId" params={{ channelId }} />}
        >
          <ArrowLeft className="rtl:-scale-x-100" aria-hidden />
        </Button>
      )}
      <div className="min-w-0 flex-1">
        <h2 className="truncate text-base font-semibold text-fg-strong">{title}</h2>
        {subtitle === undefined ? null : (
          <p className="truncate text-xs text-fg-muted">{subtitle}</p>
        )}
      </div>
      {actions}
      {wide ? (
        <Button
          variant="ghost"
          size="icon-sm"
          className="text-fg-muted"
          aria-label={closeLabel}
          render={<Link to="/c/$channelId" params={{ channelId }} />}
        >
          <X aria-hidden />
        </Button>
      ) : null}
    </header>
  )
}

function About({
  data,
  onSettings,
}: {
  readonly data: ChannelHeader
  readonly onSettings: () => void
}) {
  const { t } = useLingui()
  const channel = data.channel
  const isDm = channel.kind === "dm" || channel.kind === "group_dm"
  const kind = {
    public: t`Public channel: anyone in the workspace can find and join it.`,
    private: t`Private channel: only its members can see it.`,
    dm: t`Direct message: only the two of you can see it.`,
    group_dm: t`Group message: only the people in it can see it.`,
  }[channel.kind]
  const notify = {
    all: t`All messages`,
    mentions: t`Mentions only`,
    none: t`Nothing`,
  }[channel.notifyLevel ?? "all"]
  return (
    <dl className="divide-y divide-hairline text-base">
      {isDm ? null : (
        <div className="space-y-1 py-3">
          <dt className="text-xs font-medium text-fg-muted">
            <Trans>Name</Trans>
          </dt>
          <dd className="font-medium text-fg-strong">{channelTitle(channel)}</dd>
        </div>
      )}
      {isDm ? null : (
        <div className="space-y-1 py-3">
          <dt className="text-xs font-medium text-fg-muted">
            <Trans>Topic</Trans>
          </dt>
          <dd className={channel.topic.trim() === "" ? "text-fg-muted" : "text-fg"}>
            {channel.topic.trim() === "" ? <Trans>No topic yet.</Trans> : channel.topic}
          </dd>
        </div>
      )}
      <div className="space-y-1 py-3">
        <dt className="text-xs font-medium text-fg-muted">
          <Trans>Visibility</Trans>
        </dt>
        <dd className="flex flex-wrap items-center gap-2">
          {kind}
          {channel.archivedAt === null ? null : (
            <Badge variant="outline">
              <Trans>Archived</Trans>
            </Badge>
          )}
        </dd>
      </div>
      <div className="space-y-1 py-3">
        <dt className="text-xs font-medium text-fg-muted">
          <Trans>Your notifications</Trans>
        </dt>
        <dd>{notify}</dd>
      </div>
      <div className="py-3">
        <Button variant="outline" size="sm" onClick={onSettings}>
          <Settings aria-hidden />
          <Trans>Channel settings</Trans>
        </Button>
      </div>
    </dl>
  )
}

function Members({
  data,
  meId,
  onSettings,
}: {
  readonly data: ChannelHeader
  readonly meId: string
  readonly onSettings: () => void
}) {
  const { t } = useLingui()
  const online = useOnline()
  const isDm = data.channel.kind === "dm" || data.channel.kind === "group_dm"
  const members = data.members.toSorted(
    (a, b) => Number(online.has(b.userId)) - Number(online.has(a.userId)),
  )
  return (
    <div className="space-y-2">
      {data.myRole === "manager" && !isDm ? (
        <Button variant="outline" size="sm" onClick={onSettings}>
          <Users aria-hidden />
          <Trans>Add or remove people</Trans>
        </Button>
      ) : null}
      <ul className="-mx-2">
        {members.map((member) => {
          const here = member.userId === meId || online.has(member.userId)
          const row = (
            <>
              <span className="relative shrink-0">
                <Avatar className="size-7">
                  <AvatarFallback className="bg-tint">{initials(member.name)}</AvatarFallback>
                </Avatar>
                <PresenceDot
                  online={here}
                  className="absolute -end-0.5 -bottom-0.5 ring-2 ring-surface"
                />
              </span>
              <span className="min-w-0 flex-1 truncate">
                {member.name}
                {member.userId === meId ? (
                  <span className="text-fg-muted">
                    {" "}
                    <Trans>(you)</Trans>
                  </span>
                ) : null}
              </span>
              {here ? <span className="sr-only">{t`In chat now`}</span> : null}
              {member.role === "manager" ? (
                <span className="shrink-0 text-xs text-fg-muted">
                  <Trans>Manager</Trans>
                </span>
              ) : null}
            </>
          )
          const rowClass = "flex h-10 items-center gap-2.5 rounded-md px-2 text-base max-md:h-12"
          return (
            <li key={member.userId}>
              {member.userId === meId ? (
                <div className={rowClass}>{row}</div>
              ) : (
                <Link
                  to="/dm/$userId"
                  params={{ userId: member.userId }}
                  aria-label={t`Message ${member.name}`}
                  className={`${rowClass} hover:bg-tint focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus`}
                >
                  {row}
                </Link>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function Pins({ channelId }: { readonly channelId: ChannelId }) {
  const { t, i18n } = useLingui()
  const timeZone = useTimeZone()
  const queryClient = useQueryClient()
  const pins = useQuery(pinsQuery(channelId))
  const stamp = new Intl.DateTimeFormat(i18n.locale, { dateStyle: "medium", timeStyle: "short" })
  const [error, setError] = useState<unknown>(null)
  const unpin = useMutation({
    mutationFn: (messageId: Message["id"]) =>
      callApi((api) => api.chat.unpin({ params: { messageId } })),
    onSuccess: () => {
      setError(null)
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: chatKeys.channel(channelId) }),
        queryClient.invalidateQueries({ queryKey: chatKeys.channels }),
      ])
    },
    onError: (caught) => setError(caught),
  })
  if (pins.isPending) {
    return (
      <div className="space-y-3" aria-busy="true">
        {[0, 1].map((key) => (
          <Skeleton key={key} className="h-20 w-full" />
        ))}
      </div>
    )
  }
  if (pins.isError) return <ErrorMessage error={pins.error} onRetry={() => void pins.refetch()} />
  if (pins.data.length === 0) {
    return (
      <EmptyState
        icon={Pin}
        title={t`No pinned messages yet`}
        description={t`Pin a message from its menu to keep it here for everyone in the conversation.`}
      />
    )
  }
  return (
    <div className="space-y-2">
      {error === null ? null : <ErrorMessage error={error} />}
      <ul className="space-y-2">
        {pins.data.map((message) => (
          <li key={message.id} className="rounded-lg border border-hairline bg-surface">
            <div className="flex items-baseline gap-2 px-3 pt-2">
              <span className="min-w-0 truncate text-sm font-semibold text-fg-strong">
                {message.author.name}
              </span>
              <time
                className="shrink-0 text-xs text-fg-muted"
                title={formatMessageTime(message.createdAt, i18n.locale, "full", timeZone)}
                dateTime={new Date(message.createdAt).toISOString()}
              >
                {stamp.format(new Date(message.createdAt))}
              </time>
            </div>
            <div className="max-h-40 overflow-hidden px-3 py-1 text-base">
              <RichText doc={message.body} variant="compact" />
            </div>
            <div className="flex gap-1 border-t border-hairline px-1.5 py-1">
              <Button
                variant="ghost"
                size="xs"
                render={
                  <Link
                    to="/c/$channelId/t/$threadId"
                    params={{ channelId, threadId: message.id }}
                  />
                }
              >
                <MessageSquare aria-hidden />
                <Trans>Open thread</Trans>
              </Button>
              <Button
                variant="ghost"
                size="xs"
                disabled={unpin.isPending}
                onClick={() => unpin.mutate(message.id)}
              >
                <Pin aria-hidden />
                <Trans>Unpin</Trans>
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}

interface ChannelDetailsProps {
  readonly channelId: ChannelId
  readonly meId: string
  readonly tab: DetailsTab
}

/** The details pane beside a conversation: about, members with presence, and pinned messages. */
export function ChannelDetails({ channelId, meId, tab }: ChannelDetailsProps) {
  const { t } = useLingui()
  const navigate = useNavigate()
  const header = useQuery(channelQuery(channelId))
  const [settings, setSettings] = useState(false)
  const data = header.data
  const isDm = data?.channel.kind === "dm" || data?.channel.kind === "group_dm"

  return (
    <aside aria-label={t`Details`} className="flex h-full min-h-0 flex-1 flex-col bg-surface">
      <SidePaneHeader
        title={t`Details`}
        subtitle={data === undefined ? undefined : channelTitle(data.channel)}
        channelId={channelId}
        backLabel={t`Back to conversation`}
        closeLabel={t`Close details`}
      />
      {header.isPending ? (
        <div className="space-y-3 p-4" aria-busy="true">
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      ) : header.isError ? (
        <div className="p-4">
          <ErrorMessage error={header.error} onRetry={() => void header.refetch()} />
        </div>
      ) : (
        <Tabs
          value={tab}
          onValueChange={(value) => {
            const pane = DETAILS_TABS.find((candidate) => candidate === value)
            if (pane === undefined) return
            void navigate({
              to: "/c/$channelId",
              params: { channelId },
              search: { pane },
              replace: true,
            })
          }}
          className="min-h-0 flex-1 gap-0"
        >
          <TabsList className="w-full shrink-0 px-4">
            <TabsTrigger value="about" className="max-md:h-11">
              <Trans>About</Trans>
            </TabsTrigger>
            <TabsTrigger value="members" className="max-md:h-11">
              {isDm ? <Trans>People</Trans> : <Trans>Members</Trans>}
              <span className="text-xs text-fg-muted tabular-nums">
                {header.data.members.length}
              </span>
            </TabsTrigger>
            <TabsTrigger value="pins" className="max-md:h-11">
              <Trans>Pinned</Trans>
              {header.data.pinCount > 0 ? (
                <span className="text-xs text-fg-muted tabular-nums">{header.data.pinCount}</span>
              ) : null}
            </TabsTrigger>
          </TabsList>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
            <TabsContent value="about">
              <About data={header.data} onSettings={() => setSettings(true)} />
            </TabsContent>
            <TabsContent value="members">
              <Members data={header.data} meId={meId} onSettings={() => setSettings(true)} />
            </TabsContent>
            <TabsContent value="pins">
              <Pins channelId={channelId} />
            </TabsContent>
          </div>
        </Tabs>
      )}
      <ChannelSettingsDialog
        open={settings}
        onOpenChange={setSettings}
        channelId={channelId}
        meId={meId}
      />
    </aside>
  )
}
