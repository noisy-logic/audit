import { t } from "@lingui/core/macro"
import type { NotificationId } from "@audit/domain/ids"
import { callApi } from "../api.ts"
import { inboxHref } from "../inbox.ts"
import { keys } from "../queries.ts"
import { type ActionContext, absoluteHref, copyText, done, runAction } from "./run.ts"
import type { ActionGroup, TargetOf } from "./types.ts"

export const notificationActions = (
  context: ActionContext,
  target: TargetOf<"notification">,
): ReadonlyArray<ActionGroup> => {
  const invalidate = () => context.queryClient.invalidateQueries({ queryKey: keys.notifications })
  // The link goes where opening the row goes: the item, at the exact message or comment.
  const href = inboxHref(target.notification)
  // With `items` (a bulk selection) the group applies to every item; a state flips only when all
  // items are in it, so one click never splits a selection.
  const items = target.items ?? [target.notification]
  const read = items.every((item) => item.readAt !== null)
  const archived = items.every((item) => item.archivedAt !== null)

  return [
    [
      { id: "open", label: t`Open`, icon: "external-link", run: target.onOpen },
      {
        id: "toggle-read",
        label: read ? t`Mark as unread` : t`Mark as read`,
        icon: read ? "mail" : "mail-open",
        run: () =>
          runAction(
            () =>
              Promise.all(
                items.map((item) => {
                  const notificationId = item.id as NotificationId
                  return read
                    ? callApi((api) => api.notifications.unread({ params: { notificationId } }))
                    : callApi((api) => api.notifications.read({ params: { notificationId } }))
                }),
              ),
            { invalidate, after: () => done(read ? t`Marked as unread` : t`Marked as read`) },
          ),
      },
      {
        id: "toggle-archive",
        label: archived ? t`Unarchive` : t`Archive`,
        icon: archived ? "archive-restore" : "archive",
        run: () =>
          runAction(
            () =>
              Promise.all(
                items.map((item) => {
                  const notificationId = item.id as NotificationId
                  return archived
                    ? callApi((api) => api.notifications.unarchive({ params: { notificationId } }))
                    : callApi((api) => api.notifications.archive({ params: { notificationId } }))
                }),
              ),
            {
              invalidate,
              after: () => done(archived ? t`Notification unarchived` : t`Notification archived`),
            },
          ),
      },
    ],
    ...(href === null
      ? []
      : [
          [
            {
              id: "copy-link",
              label: t`Copy link`,
              icon: "copy" as const,
              run: () => copyText(absoluteHref(href), t`Link copied`),
            },
          ],
        ]),
  ]
}
