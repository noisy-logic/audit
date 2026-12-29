import type { ChannelId } from "@audit/domain/ids"
import { createFileRoute } from "@tanstack/solid-router"
import { Show } from "solid-js"
import { AdminChannelPage } from "../chat/admin-channel.tsx"

export const Route = createFileRoute("/_app/admin/channels/$channelId")({
  staticData: { screen: true },
  component: () => {
    const params = Route.useParams()
    return (
      <Show when={params().channelId} keyed>
        {(channelId) => <AdminChannelPage channelId={channelId as ChannelId} />}
      </Show>
    )
  },
})
