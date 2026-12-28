import { createMedia, PHONE } from "@audit/kit/media.ts"
import { EmptyState } from "@audit/kit/empty"
import { chatLandingChannelId, readLastChannel } from "@audit/web-core/chat/model"
import { channelHref } from "@audit/web-core/entity-links"
import { t } from "@lingui/core/macro"
import { useNavigate } from "@tanstack/solid-router"
import MessagesSquare from "lucide-solid/icons/messages-square"
import { createEffect, Show, untrack } from "solid-js"
import { usePageTitle } from "../shell/page-title.ts"
import { useChannels } from "./chat-data.ts"

/** `/chat`: the last conversation on wide screens, the list on phones (drawn by the layout). */
export const ChatIndex = () => {
  const phone = createMedia(PHONE)
  const channels = useChannels()
  const navigate = useNavigate()
  usePageTitle(() => t`Chat`)
  createEffect(() => {
    if (phone() || channels.data === undefined) return
    const id = chatLandingChannelId(
      channels.data.filter((channel) => channel.archivedAt === null),
      readLastChannel(),
    )
    // Navigating reads where the router is: followed, the effect would run again for its own move.
    if (id !== undefined) untrack(() => void navigate({ href: channelHref(id), replace: true }))
  })
  return (
    <Show when={!phone() && channels.data !== undefined}>
      <div class="flex flex-1 items-center justify-center p-8">
        <EmptyState
          icon={MessagesSquare}
          title={t`No conversations yet`}
          description={t`Start a channel for a subject, or a direct message with someone.`}
        />
      </div>
    </Show>
  )
}
