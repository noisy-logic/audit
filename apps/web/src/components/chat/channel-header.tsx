import { useId, useState, type ReactNode } from "react"
import { plural } from "@lingui/core/macro"
import { Trans, useLingui } from "@lingui/react/macro"
import { useNavigate } from "@tanstack/react-router"
import { ChevronDown, Hash, Info, Lock, Pin, Search, Users } from "lucide-react"
import type { ChannelHeader as ChannelHeaderData } from "@audit/domain/chat/schema"
import { Button } from "@audit/ui/button.tsx"
import { Input } from "@audit/ui/input.tsx"
import { Label } from "@audit/ui/label.tsx"
import { Popover, PopoverContent, PopoverTrigger } from "@audit/ui/popover.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "@audit/ui/tooltip.tsx"
import { EntityActionsButton } from "../actions/entity-menu.tsx"
import type { DetailsTab } from "@audit/web-core/chat/model"
import { channelTitle } from "@audit/web-core/chat/channel-title"
import { PresenceDot, useOnline } from "./chat-presence.tsx"
import { useWideScreen } from "./use-wide-screen.ts"

function HeaderButton({
  label,
  onClick,
  children,
  className = "",
}: {
  readonly label: string
  readonly onClick: () => void
  readonly children: ReactNode
  readonly className?: string
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="sm"
            className={`text-fg-muted max-md:min-w-11 ${className}`}
            aria-label={label}
            onClick={onClick}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

/** Searches messages on the search page; the API searches every channel the person can read. */
function MessageSearch() {
  const { t } = useLingui()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const inputId = useId()
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="text-fg-muted"
                  aria-label={t`Search messages`}
                />
              }
            />
          }
        >
          <Search aria-hidden />
        </TooltipTrigger>
        <TooltipContent>{t`Search messages`}</TooltipContent>
      </Tooltip>
      <PopoverContent align="end" className="w-80" aria-label={t`Search messages`}>
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault()
            const q = query.trim()
            setOpen(false)
            void navigate({
              to: "/search",
              search: {
                q: q === "" ? undefined : q,
                types: "message",
                projectId: undefined,
                authorId: undefined,
                from: undefined,
                to: undefined,
                mentionsMe: undefined,
                cursor: undefined,
              },
            })
          }}
        >
          <Label htmlFor={inputId}>
            <Trans>Search messages</Trans>
          </Label>
          <Input
            id={inputId}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <p className="text-xs text-fg-muted">
            <Trans>Results include every channel and conversation you can read.</Trans>
          </p>
          <div className="flex justify-end">
            <Button type="submit" size="sm">
              <Trans>Search</Trans>
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  )
}

interface ChannelHeaderProps {
  readonly data: ChannelHeaderData
  readonly titleId: string
  readonly onOpenPane: (tab: DetailsTab) => void
  readonly onSettings: () => void
  readonly aiMenu: ReactNode
}

/**
 * The conversation's 48 px header: Back (phones), the name (it opens the details), the topic,
 * then members, pins, search, AI and the channel menu.
 */
export function ChannelHeader({
  data,
  titleId,
  onOpenPane,
  onSettings,
  aiMenu,
}: ChannelHeaderProps) {
  const { t } = useLingui()
  const wide = useWideScreen()
  const online = useOnline()
  const channel = data.channel
  const title = channelTitle(channel)
  const isDm = channel.kind === "dm" || channel.kind === "group_dm"
  const [person] = channel.people
  const topic = channel.topic.trim()

  return (
    <header className="flex h-12 shrink-0 items-center gap-1 border-b border-hairline ps-2 pe-2 md:ps-4">
      <div className="flex min-w-0 flex-1 items-center gap-3 max-md:gap-0.5">
        <h1 id={titleId} className={wide ? "min-w-0 shrink" : "sr-only"}>
          {wide ? (
            <button
              type="button"
              onClick={() => onOpenPane("about")}
              aria-describedby={`${titleId}-hint`}
              className="flex h-8 max-w-full min-w-0 items-center gap-1.5 rounded-md px-1.5 text-start text-base font-semibold text-fg-strong hover:bg-tint focus-visible:outline-2 focus-visible:outline-focus max-md:h-11"
            >
              {channel.kind === "public" ? (
                <Hash className="size-4 shrink-0 text-fg-muted" aria-hidden />
              ) : channel.kind === "private" ? (
                <Lock className="size-4 shrink-0 text-fg-muted" aria-hidden />
              ) : channel.kind === "dm" && person !== undefined ? (
                <PresenceDot online={online.has(person.id)} />
              ) : null}
              <span className="truncate">
                {channel.kind === "public" || channel.kind === "private" ? channel.name : title}
              </span>
              <ChevronDown className="size-3.5 shrink-0 text-fg-muted" aria-hidden />
            </button>
          ) : (
            title
          )}
        </h1>
        {wide ? null : (
          // Phones: the top bar above names the conversation and leads back to the list.
          <HeaderButton label={t`Show channel details`} onClick={() => onOpenPane("about")}>
            <Info aria-hidden />
          </HeaderButton>
        )}
        <span id={`${titleId}-hint`} hidden>
          {t`Show channel details`}
        </span>
        {topic === "" || !wide ? null : (
          <p
            className="hidden min-w-0 flex-1 truncate border-s border-hairline ps-3 text-sm text-fg-muted lg:block"
            title={topic}
          >
            {topic}
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        {isDm ? null : (
          <HeaderButton
            label={plural(data.members.length, { one: "# member", other: "# members" })}
            onClick={() => onOpenPane("members")}
          >
            <Users aria-hidden />
            <span className="tabular-nums">{data.members.length}</span>
          </HeaderButton>
        )}
        <HeaderButton
          label={plural(data.pinCount, {
            one: "# pinned message",
            other: "# pinned messages",
          })}
          onClick={() => onOpenPane("pins")}
        >
          <Pin aria-hidden />
          {data.pinCount > 0 ? <span className="tabular-nums">{data.pinCount}</span> : null}
        </HeaderButton>
        <MessageSearch />
        {aiMenu}
        <EntityActionsButton
          target={{ kind: "channel", channel, onSettings }}
          label={t`Channel menu`}
          size="icon-sm"
        />
      </div>
    </header>
  )
}
