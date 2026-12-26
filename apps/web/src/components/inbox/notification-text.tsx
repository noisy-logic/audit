import { useQuery } from "@tanstack/react-query"
import type { Notification } from "@audit/domain/notifications/schema"
import { Avatar, AvatarFallback } from "@audit/ui/avatar.tsx"
import { channelsQuery } from "@audit/web-core/chat/queries"
import { useEnabledComponents } from "../../lib/extensions/enabled.ts"
import { subjectOf } from "@audit/web-core/inbox"
import { membersQuery } from "@audit/web-core/queries"
import { initials } from "@audit/web-core/path"
import { KindIcon, useActionText } from "./kind.tsx"

export interface NotificationParts {
  /** Who did it; undefined for system notices (reminders, due dates) or an unknown person. */
  readonly actor: string | undefined
  /** The rest of the sentence after the actor, or the whole notice without one. */
  readonly action: string
  /** What it is about: a task key and title, a doc, an event, a channel. Empty when unknown. */
  readonly subject: string
}

/** Resolves a notification to "who · did what · to what", with names from members and channels. */
export const useNotificationParts = (): ((notification: Notification) => NotificationParts) => {
  const members = useQuery(membersQuery)
  const channels = useQuery(channelsQuery)
  const components = useEnabledComponents()
  const actionText = useActionText()
  return (notification) => {
    // A component's notice reads "Mail · Quarterly report"; one turned off since keeps a general text.
    const component = components.find(({ id }) => id === notification.payload["componentId"])
    const actor =
      notification.actorId === null
        ? undefined
        : members.data?.find((member) => member.userId === notification.actorId)?.displayName
    let subject = subjectOf(notification)
    const channelId = notification.payload["channelId"]
    if (subject === "" && typeof channelId === "string") {
      const channel = channels.data?.find((candidate) => candidate.id === channelId)
      if (channel !== undefined) {
        subject =
          channel.kind === "dm" || channel.kind === "group_dm"
            ? channel.people.map((person) => person.name).join(", ")
            : `#${channel.name}`
      }
    }
    return { actor, action: component?.name ?? actionText(notification.kind), subject }
  }
}

/** The sentence of a notification, with the actor and the subject emphasised. */
export function NotificationSentence({ parts }: { readonly parts: NotificationParts }) {
  const { actor, action, subject } = parts
  return (
    <>
      {actor !== undefined && <span className="font-medium text-fg-strong">{actor} </span>}
      <span className="text-fg-muted">{action}</span>
      {subject !== "" && (
        <>
          <span className="text-fg-muted">{actor === undefined ? " · " : " "}</span>
          {/* A task key never breaks at its dash. */}
          <span className="font-medium text-fg-strong">
            {subject.replace(/^([A-Z][A-Z0-9]*)-(\d+)/, "$1\u2011$2")}
          </span>
        </>
      )}
    </>
  )
}

/** The actor's initials, or the kind's icon for system notices; decorative. */
export function NotificationAvatar({
  notification,
  actor,
}: {
  readonly notification: Notification
  readonly actor: string | undefined
}) {
  return (
    <Avatar className="size-8" aria-hidden="true">
      <AvatarFallback className="bg-recessed">
        {actor === undefined ? (
          <KindIcon kind={notification.kind} className="size-4 text-fg-muted" />
        ) : (
          initials(actor)
        )}
      </AvatarFallback>
    </Avatar>
  )
}
