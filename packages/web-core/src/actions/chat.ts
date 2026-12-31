import { t } from "@lingui/core/macro"
import type { Message } from "@audit/domain/chat/schema"
import type { Me } from "@audit/domain/identity/schema"
import type { ChannelId, MessageId } from "@audit/domain/ids"
import type { JsonNode } from "@audit/editor/json"
import { callApi } from "../api.ts"
import { chatKeys } from "../chat/queries.ts"
import { putMessage } from "../chat/window.ts"
import { channelHref, messageHref } from "../entity-links.ts"
import { type ActionContext, absoluteHref, copyText, done, go, runAction } from "./run.ts"
import type { ActionGroup, EntityAction, TargetOf } from "./types.ts"

const invalidateChat = (context: ActionContext) => () =>
  context.queryClient.invalidateQueries({ queryKey: ["chat"] })

export const channelActions = (
  context: ActionContext,
  target: TargetOf<"channel">,
): ReadonlyArray<ActionGroup> => {
  const { channel } = target
  const channelId = channel.id as ChannelId
  const href = channelHref(channel.id)
  const invalidate = invalidateChat(context)
  const archived = channel.archivedAt !== null

  const setLevel = (level: "all" | "mentions" | "none") =>
    runAction(
      () =>
        callApi((api) =>
          api.chat.setNotify({ params: { channelId }, payload: { level, mutedUntil: null } }),
        ),
      { invalidate },
    )

  return [
    [
      { id: "open", label: t`Open`, run: () => go(context, href) },
      {
        id: "mark-read",
        label: t`Mark as read`,
        icon: "mail-open",
        run: () =>
          runAction(
            async () => {
              const page = await callApi((api) =>
                api.chat.messages({ params: { channelId }, query: { limit: 1 } }),
              )
              const newest = page.messages[page.messages.length - 1]
              if (newest === undefined) return
              await callApi((api) =>
                api.chat.markRead({ params: { channelId }, payload: { messageId: newest.id } }),
              )
            },
            { invalidate },
          ),
      },
      {
        id: "notifications",
        label: t`Notifications`,
        icon: "bell-off",
        children: [
          { id: "notify-all", label: t`All messages`, run: () => setLevel("all") },
          { id: "notify-mentions", label: t`Mentions only`, run: () => setLevel("mentions") },
          { id: "notify-none", label: t`Nothing`, run: () => setLevel("none") },
        ],
      },
      { id: "settings", label: t`Settings`, icon: "settings", run: target.onSettings },
    ],
    [
      {
        id: "copy-link",
        label: t`Copy link`,
        icon: "copy",
        run: () => copyText(absoluteHref(href), t`Link copied`),
      },
    ],
    [
      {
        id: "leave",
        label: t`Leave`,
        icon: "log-out",
        variant: "destructive",
        confirm: {
          title: t`Leave “${channel.name}”?`,
          description: t`You will stop receiving messages from this channel.`,
          confirmLabel: t`Leave`,
        },
        run: () =>
          runAction(() => callApi((api) => api.chat.leaveChannel({ params: { channelId } })), {
            invalidate,
            after: () => done(t`Left channel`),
          }),
      },
      {
        id: "archive",
        label: archived ? t`Unarchive` : t`Archive`,
        icon: "archive",
        variant: archived ? "default" : "destructive",
        confirm: archived
          ? undefined
          : {
              title: t`Archive “${channel.name}”?`,
              description: t`The channel becomes read-only for everyone.`,
              confirmLabel: t`Archive`,
            },
        run: () =>
          runAction(
            () =>
              archived
                ? callApi((api) => api.chat.unarchiveChannel({ params: { channelId } }))
                : callApi((api) => api.chat.archiveChannel({ params: { channelId } })),
            {
              invalidate,
              after: () => done(archived ? t`Channel unarchived` : t`Channel archived`),
            },
          ),
      },
    ],
  ]
}

export const messageActions = (
  context: ActionContext,
  target: TargetOf<"message">,
  me: Me | undefined,
): ReadonlyArray<ActionGroup> => {
  const { message, channelId } = target
  const messageId = message.id as MessageId
  const href = messageHref(channelId, message.id)
  const own = me?.userId === message.author.id
  const deleted = message.deletedAt !== null
  // The message itself is put back in place from the answer; only the lists around it are asked again.
  const invalidate = () =>
    Promise.all(
      [
        chatKeys.saved,
        chatKeys.pins(channelId as ChannelId),
        chatKeys.threads,
        chatKeys.channel(channelId as ChannelId),
      ].map((queryKey) => context.queryClient.invalidateQueries({ queryKey })),
    )

  const toggle = (
    on: boolean,
    enable: () => Promise<Message>,
    disable: () => Promise<Message>,
    confirmation: { readonly enabled: string; readonly disabled: string },
  ) =>
    runAction(() => (on ? disable() : enable()).then(putMessage), {
      invalidate,
      after: () => done(on ? confirmation.disabled : confirmation.enabled),
    })

  const optional = (
    id: string,
    label: string,
    icon: EntityAction["icon"],
    run: (() => void) | undefined,
  ): ReadonlyArray<EntityAction> =>
    run === undefined ? [] : [{ id, label, icon, disabled: deleted, run }]

  return [
    [
      ...optional("reply", t`Reply in thread`, "corner-down-right", target.onReply),
      {
        id: "save",
        label: message.saved ? t`Unsave` : t`Save`,
        icon: message.saved ? "bookmark-x" : "bookmark",
        disabled: deleted,
        run: () =>
          toggle(
            message.saved,
            () => callApi((api) => api.chat.save({ params: { messageId } })),
            () => callApi((api) => api.chat.unsave({ params: { messageId } })),
            { enabled: t`Saved`, disabled: t`Removed from saved` },
          ),
      },
      ...(target.canPin
        ? [
            {
              id: "pin",
              label: message.pinned ? t`Unpin` : t`Pin`,
              icon: message.pinned ? ("pin-off" as const) : ("pin" as const),
              disabled: deleted,
              run: () =>
                toggle(
                  message.pinned,
                  () => callApi((api) => api.chat.pin({ params: { messageId } })),
                  () => callApi((api) => api.chat.unpin({ params: { messageId } })),
                  { enabled: t`Pinned`, disabled: t`Unpinned` },
                ),
            },
          ]
        : []),
      ...optional("create-task", t`Create task`, "list-plus", target.onCreateTask),
    ],
    [
      {
        id: "copy-text",
        label: t`Copy text`,
        icon: "copy",
        disabled: deleted,
        run: () => {
          // The editor's schema loads only when text is copied: the action list is part of every
          // page, the editor is not.
          void import("../editor/restricted-clipboard.ts")
            .then(({ readerText }) => readerText(context.queryClient, message.body as JsonNode))
            .then((text) => copyText(text, t`Text copied`))
        },
      },
      {
        id: "copy-link",
        label: t`Copy link`,
        icon: "link-2",
        run: () => copyText(absoluteHref(href), t`Link copied`),
      },
    ],
    ...(own && !deleted
      ? [
          [
            // Lists without an inline editor (Saved, Threads) leave Edit out rather than show a
            // dead item.
            ...(target.onEdit === undefined
              ? []
              : [{ id: "edit", label: t`Edit`, icon: "pencil" as const, run: target.onEdit }]),
            {
              id: "delete",
              label: t`Delete`,
              icon: "trash-2" as const,
              variant: "destructive" as const,
              confirm: {
                title: t`Delete this message?`,
                description: t`The message is removed for everyone.`,
                confirmLabel: t`Delete`,
              },
              run: () =>
                runAction(
                  () =>
                    callApi((api) => api.chat.deleteMessage({ params: { messageId } })).then(
                      putMessage,
                    ),
                  { invalidate, after: () => done(t`Message deleted`) },
                ),
            },
          ],
        ]
      : []),
  ]
}
