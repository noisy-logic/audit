import { useLingui } from "@lingui/react/macro"
import { useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import { Archive, ArchiveRestore, Copy, MailOpen, Mail, ExternalLink } from "lucide-react"
import type { NotificationId } from "@audit/domain/ids"
import { callApi } from "@audit/web-core/api"
import { inboxHref } from "@audit/web-core/inbox"
import { keys } from "@audit/web-core/queries"
import type { ActionGroup, EntityTarget } from "./types.ts"
import { absoluteHref, useCopyText, useRunAction } from "./shared.ts"

type NotificationTarget = Extract<EntityTarget, { kind: "notification" }>

export const useNotificationActions = (
  target: NotificationTarget | null,
): ReadonlyArray<ActionGroup> => {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const run = useRunAction(() => queryClient.invalidateQueries({ queryKey: keys.notifications }))
  const copy = useCopyText()
  if (target === null) return []
  // The link goes where opening the row goes: the item, at the exact message or comment.
  const href = inboxHref(target.notification)
  // With `items` (a bulk selection) the group applies to every item; a state flips
  // only when all items are in it, so one click never splits a selection.
  const items = target.items ?? [target.notification]
  const read = items.every((item) => item.readAt !== null)
  const archived = items.every((item) => item.archivedAt !== null)

  return [
    [
      { id: "open", label: t`Open`, icon: ExternalLink, run: target.onOpen },
      {
        id: "toggle-read",
        label: read ? t`Mark as unread` : t`Mark as read`,
        icon: read ? Mail : MailOpen,
        run: () =>
          run.mutate(
            () =>
              Promise.all(
                items.map((item) => {
                  const notificationId = item.id as NotificationId
                  return read
                    ? callApi((api) => api.notifications.unread({ params: { notificationId } }))
                    : callApi((api) => api.notifications.read({ params: { notificationId } }))
                }),
              ),
            {
              onSuccess: () => toast.success(read ? t`Marked as unread` : t`Marked as read`),
            },
          ),
      },
      {
        id: "toggle-archive",
        label: archived ? t`Unarchive` : t`Archive`,
        icon: archived ? ArchiveRestore : Archive,
        run: () =>
          run.mutate(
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
              onSuccess: () =>
                toast.success(archived ? t`Notification unarchived` : t`Notification archived`),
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
              icon: Copy,
              run: () => copy(absoluteHref(href), t`Link copied`),
            },
          ],
        ]),
  ]
}
