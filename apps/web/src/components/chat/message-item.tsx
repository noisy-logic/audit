import { memo, useEffect, useRef, useState, useSyncExternalStore, type PointerEvent } from "react"
import { plural } from "@lingui/core/macro"
import { Trans, useLingui } from "@lingui/react/macro"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Bookmark, Check, MessageSquare, Pin, SmilePlus } from "lucide-react"
import type { Message } from "@audit/domain/chat/schema"
import type { ChannelId, MessageId } from "@audit/domain/ids"
import type { RichDoc } from "@audit/domain/tasks/schema"
import { Avatar, AvatarFallback } from "@audit/ui/avatar.tsx"
import { Button } from "@audit/ui/button.tsx"
import { Popover, PopoverContent, PopoverTrigger } from "@audit/ui/popover.tsx"
import { Toolbar } from "@audit/ui/toolbar.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "@audit/ui/tooltip.tsx"
import { EntityActionsButton, EntityContextMenu } from "../actions/entity-menu.tsx"
import type { EntityTarget } from "../actions/types.ts"
import { callApi } from "@audit/web-core/api"
import { messageChangeKeys } from "@audit/web-core/chat/queries"
import { initials } from "@audit/web-core/path"
import { useTimeZone } from "../use-me.ts"
import { ErrorMessage } from "../feedback.tsx"
import { Composer } from "./composer.tsx"
import { RichText } from "../rich-text/rich-text.tsx"
import { formatMessageTime } from "@audit/web-core/chat/format-time"

export const REACTION_EMOJIS = ["👍", "❤️", "🎉", "👀", "😂", "🙏"] as const
/** The reactions offered right on the action row; the rest are one click further. */
const QUICK_REACTIONS = REACTION_EMOJIS.slice(0, 3)

// On touch screens there is no hover: a tap on a message shows its action row, one at a time.
let touched: string | null = null
const touchListeners = new Set<() => void>()
const setTouched = (id: string | null) => {
  touched = id
  for (const listener of touchListeners) listener()
}
const subscribeTouched = (listener: () => void) => {
  touchListeners.add(listener)
  return () => {
    touchListeners.delete(listener)
  }
}
const INTERACTIVE =
  "a, button, input, textarea, select, [contenteditable='true'], [role='menuitem']"

/** The author's avatar, or the time on a hover for the follow-up messages of a group. */
function Gutter({
  message,
  compact,
  locale,
  timeZone,
}: {
  readonly message: Message
  readonly compact: boolean
  readonly locale: string
  readonly timeZone: string | undefined
}) {
  if (compact) {
    return (
      <time
        className="block pt-0.5 text-end text-[11px] leading-5 text-fg-muted opacity-0 group-hover/message:opacity-100 group-focus-within/message:opacity-100"
        dateTime={new Date(message.createdAt).toISOString()}
        title={formatMessageTime(message.createdAt, locale, "full", timeZone)}
      >
        {formatMessageTime(message.createdAt, locale, "short", timeZone)}
      </time>
    )
  }
  return (
    <Avatar className="mt-0.5 size-8">
      <AvatarFallback className="bg-tint">{initials(message.author.name)}</AvatarFallback>
    </Avatar>
  )
}

interface MessageItemProps {
  readonly message: Message
  readonly channelId: ChannelId
  readonly meId: string
  readonly canPin: boolean
  /** A follow-up from the same author shortly after: no avatar or name, only the body. */
  readonly compact?: boolean
  readonly onOpenThread?: (messageId: MessageId) => void
  readonly threadActive?: boolean
  readonly onCreateTask?: (message: Message) => void
}

/**
 * One chat message: avatar and name (unless it continues a group), body, reactions, the thread's
 * reply summary, and an action row that floats in on hover, focus or tap. The same actions are
 * on right-click (or long-press) and in the "…" menu. Own messages can be edited and deleted.
 *
 * Memoized: a list renders a row again only when its message (kept by the query client's
 * structural sharing while unchanged) or one of its other props changes, so callers pass stable
 * callbacks.
 */
export const MessageItem = memo(function MessageItem({
  message,
  channelId,
  meId,
  canPin,
  compact = false,
  onOpenThread,
  threadActive = false,
  onCreateTask,
}: MessageItemProps) {
  const { t, i18n } = useLingui()
  const timeZone = useTimeZone()
  const queryClient = useQueryClient()
  const [editing, setEditing] = useState(false)
  // Leaving the editor puts focus back on the message's More actions, where editing started.
  const toolbarRef = useRef<HTMLDivElement>(null)
  const returnFocus = useRef(false)
  const stopEditing = () => {
    returnFocus.current = true
    setEditing(false)
  }
  useEffect(() => {
    if (editing || !returnFocus.current) return
    returnFocus.current = false
    toolbarRef.current?.querySelector<HTMLElement>("button:last-of-type")?.focus()
  }, [editing])
  const [picking, setPicking] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const isTouched = useSyncExternalStore(
    subscribeTouched,
    () => touched === message.id,
    () => false,
  )
  const isMine = message.author.id === meId
  const invalidate = () =>
    Promise.all(
      messageChangeKeys(channelId).map((key) => queryClient.invalidateQueries({ queryKey: key })),
    )

  const run = useMutation({
    mutationFn: (action: () => Promise<unknown>) => action(),
    onSuccess: () => {
      setError(null)
      return invalidate()
    },
    onError: (caught) => setError(caught),
  })

  const react = (emoji: string) => {
    const mine = message.reactions.some((reaction) => reaction.emoji === emoji && reaction.mine)
    run.mutate(() =>
      mine
        ? callApi((api) =>
            api.chat.removeReaction({ params: { messageId: message.id }, payload: { emoji } }),
          )
        : callApi((api) =>
            api.chat.addReaction({ params: { messageId: message.id }, payload: { emoji } }),
          ),
    )
  }

  const deleted = message.deletedAt !== null
  const replies =
    onOpenThread === undefined || message.replyCount === 0 ? null : (
      <button
        type="button"
        onClick={() => onOpenThread(message.id)}
        className="group/replies relative mt-1 -ms-1 flex h-7 max-w-full items-center gap-2 rounded-md px-1 text-sm hover:bg-surface focus-visible:outline-2 focus-visible:outline-focus after:absolute after:-inset-y-2 after:inset-x-0 md:after:hidden"
      >
        <MessageSquare className="size-3.5 shrink-0 text-fg-muted" aria-hidden />
        <span className="font-medium text-link group-hover/replies:underline">
          {plural(message.replyCount, { one: "# reply", other: "# replies" })}
        </span>
        {message.lastReplyAt === null ? null : (
          <span className="truncate text-xs text-fg-muted">
            {t`Last reply ${formatMessageTime(message.lastReplyAt, i18n.locale, "short", timeZone)}`}
          </span>
        )}
      </button>
    )

  if (deleted) {
    return (
      <div className="flex gap-3 px-4 py-1">
        <div className="w-8 shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="text-sm text-fg-muted italic">
            <Trans>This message was deleted.</Trans>
          </p>
          {replies}
        </div>
      </div>
    )
  }

  const actionTarget: EntityTarget = {
    kind: "message",
    message,
    channelId,
    canPin,
    onReply: onOpenThread === undefined ? undefined : () => onOpenThread(message.id),
    onCreateTask: onCreateTask === undefined ? undefined : () => onCreateTask(message),
    onEdit: isMine ? () => setEditing(true) : undefined,
  }

  const onPointerUp = (event: PointerEvent<HTMLElement>) => {
    if (event.pointerType !== "touch") return
    if (event.target instanceof Element && event.target.closest(INTERACTIVE) !== null) return
    setTouched(isTouched ? null : message.id)
  }

  const rowVisible = isTouched || picking
  const article = (
    <article
      aria-label={t`${message.author.name}, ${formatMessageTime(message.createdAt, i18n.locale, "full", timeZone)}`}
      onPointerUp={onPointerUp}
      className={`group/message relative flex gap-3 px-4 ${compact ? "py-0.5" : "pt-2 pb-0.5"} ${
        threadActive ? "bg-tint" : message.pinned ? "bg-warning/5" : "hover:bg-elevated"
      } ${rowVisible ? "bg-elevated" : ""} focus-within:bg-elevated`}
    >
      <div className="w-8 shrink-0">
        <Gutter message={message} compact={compact} locale={i18n.locale} timeZone={timeZone} />
      </div>
      <div className="min-w-0 flex-1">
        {message.pinned || message.saved ? (
          <p className="flex items-center gap-3 text-xs text-fg-muted">
            {message.pinned ? (
              <span className="flex items-center gap-1">
                <Pin className="size-3" aria-hidden />
                <Trans>Pinned</Trans>
              </span>
            ) : null}
            {message.saved ? (
              <span className="flex items-center gap-1">
                <Bookmark className="size-3" aria-hidden />
                <Trans>Saved</Trans>
              </span>
            ) : null}
          </p>
        ) : null}
        {compact ? null : (
          <header className="flex min-w-0 items-baseline gap-2">
            <span className="truncate text-base font-semibold text-fg-strong">
              {message.author.name}
            </span>
            <time
              className="shrink-0 text-xs text-fg-muted"
              dateTime={new Date(message.createdAt).toISOString()}
              title={formatMessageTime(message.createdAt, i18n.locale, "full", timeZone)}
            >
              {formatMessageTime(message.createdAt, i18n.locale, "short", timeZone)}
            </time>
          </header>
        )}

        {editing ? (
          <div className="my-1">
            <Composer
              channelId={channelId}
              placeholder={t`Edit message`}
              submitLabel={t`Save`}
              submitIcon={Check}
              initial={message.body as RichDoc}
              focusOnMount
              onCancel={stopEditing}
              onSubmit={async (body) => {
                await callApi((api) =>
                  api.chat.editMessage({
                    params: { messageId: message.id },
                    payload: { body, version: message.version },
                  }),
                )
                stopEditing()
                await invalidate()
              }}
            />
          </div>
        ) : (
          <div className="text-base text-fg">
            <RichText doc={message.body} variant="compact" />
            {message.editedAt === null ? null : (
              <span className="text-xs text-fg-muted">
                <Trans>(edited)</Trans>
              </span>
            )}
          </div>
        )}

        {message.reactions.length === 0 ? null : (
          <div className="mt-1 flex flex-wrap items-center gap-1">
            {message.reactions.map((reaction) => (
              <button
                key={reaction.emoji}
                type="button"
                aria-pressed={reaction.mine}
                aria-label={
                  reaction.mine
                    ? t`${reaction.emoji} ${reaction.count}, including you`
                    : t`${reaction.emoji} ${reaction.count}`
                }
                disabled={run.isPending}
                onClick={() => react(reaction.emoji)}
                className={`relative flex h-6 items-center gap-1 rounded-full border px-2 text-xs focus-visible:outline-2 focus-visible:outline-focus after:absolute after:-inset-y-2.5 after:inset-x-0 md:after:hidden ${
                  reaction.mine
                    ? "border-accent/50 bg-accent/10 font-medium text-fg-strong"
                    : "border-line bg-surface text-fg hover:bg-tint"
                }`}
              >
                <span aria-hidden>{reaction.emoji}</span>
                <span aria-hidden>{reaction.count}</span>
              </button>
            ))}
          </div>
        )}

        {replies}
        {error === null ? null : <ErrorMessage error={error} />}
      </div>

      {editing ? null : (
        <Toolbar
          ref={toolbarRef}
          aria-label={t`Message actions`}
          className={`absolute -top-3 end-4 z-10 flex items-center gap-0.5 rounded-lg border border-line bg-surface p-0.5 shadow-sm group-hover/message:opacity-100 group-focus-within/message:opacity-100 ${
            rowVisible ? "opacity-100" : "opacity-0"
          }`}
        >
          {QUICK_REACTIONS.map((emoji) => (
            <Button
              key={emoji}
              type="button"
              variant="ghost"
              size="icon-sm"
              className="max-md:hidden"
              aria-label={t`React with ${emoji}`}
              onClick={() => react(emoji)}
            >
              <span aria-hidden>{emoji}</span>
            </Button>
          ))}
          <Popover open={picking} onOpenChange={setPicking}>
            <Tooltip>
              <TooltipTrigger
                render={
                  <PopoverTrigger
                    render={
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t`Add reaction`}
                      />
                    }
                  />
                }
              >
                <SmilePlus aria-hidden />
              </TooltipTrigger>
              <TooltipContent>{t`Add reaction`}</TooltipContent>
            </Tooltip>
            <PopoverContent align="end" className="w-auto p-1" aria-label={t`Add reaction`}>
              <div className="flex gap-0.5">
                {REACTION_EMOJIS.map((emoji) => (
                  <Button
                    key={emoji}
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t`React with ${emoji}`}
                    onClick={() => {
                      react(emoji)
                      setPicking(false)
                    }}
                  >
                    <span aria-hidden className="text-lg">
                      {emoji}
                    </span>
                  </Button>
                ))}
              </div>
            </PopoverContent>
          </Popover>
          {onOpenThread === undefined ? null : (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t`Reply`}
                    onClick={() => onOpenThread(message.id)}
                  />
                }
              >
                <MessageSquare aria-hidden />
              </TooltipTrigger>
              <TooltipContent>{t`Reply in thread`}</TooltipContent>
            </Tooltip>
          )}
          <EntityActionsButton target={actionTarget} label={t`More actions`} size="icon-sm" />
        </Toolbar>
      )}
    </article>
  )
  if (editing) return article
  return <EntityContextMenu target={actionTarget}>{article}</EntityContextMenu>
})
