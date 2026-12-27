import { useEffect, useState } from "react"
import { Trans, useLingui } from "@lingui/react/macro"
import { useQuery } from "@tanstack/react-query"
import { createFileRoute, useNavigate } from "@tanstack/react-router"
import { Compass, MessagesSquare, Plus } from "lucide-react"
import { Button } from "@audit/ui/button.tsx"
import { Skeleton } from "@audit/ui/skeleton.tsx"
import { BrowseChannelsDialog, CreateChannelDialog } from "../components/chat/dialogs.tsx"
import { chatLandingChannelId, readLastChannel } from "@audit/web-core/chat/model"
import { useWideScreen } from "../components/chat/use-wide-screen.ts"
import { EmptyState, ErrorMessage } from "../components/feedback.tsx"
import { channelsQuery } from "@audit/web-core/chat/queries"

export const Route = createFileRoute("/_app/_chat/chat/")({
  component: ChatIndex,
})

/**
 * `/chat` on wide screens opens the last visited channel, or the first one.
 * On narrow screens the layout shows the channel list instead, so this renders nothing.
 */
function ChatIndex() {
  const { t } = useLingui()
  const navigate = useNavigate()
  const wide = useWideScreen()
  const channels = useQuery(channelsQuery)
  const [creating, setCreating] = useState(false)
  const [browsing, setBrowsing] = useState(false)

  const target =
    channels.data === undefined ? undefined : chatLandingChannelId(channels.data, readLastChannel())

  useEffect(() => {
    if (!wide || target === undefined) return
    void navigate({ to: "/c/$channelId", params: { channelId: target }, replace: true })
  }, [wide, target, navigate])

  if (!wide) return null
  if (channels.isError) {
    return (
      <div className="m-auto w-full max-w-md p-4">
        <ErrorMessage error={channels.error} onRetry={() => void channels.refetch()} />
      </div>
    )
  }
  if (channels.isPending || target !== undefined) {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-surface" aria-busy="true">
        <div className="flex h-12 shrink-0 items-center border-b border-hairline px-4">
          <Skeleton className="h-4 w-40" />
        </div>
      </div>
    )
  }

  return (
    <div className="m-auto w-full max-w-lg p-6">
      <EmptyState
        icon={MessagesSquare}
        title={t`No channels yet`}
        description={t`Create a channel to start a conversation with your team.`}
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <Button onClick={() => setCreating(true)}>
              <Plus aria-hidden />
              <Trans>Create channel</Trans>
            </Button>
            <Button variant="outline" onClick={() => setBrowsing(true)}>
              <Compass aria-hidden />
              <Trans>Browse channels</Trans>
            </Button>
          </div>
        }
      />
      <CreateChannelDialog open={creating} onOpenChange={setCreating} />
      <BrowseChannelsDialog open={browsing} onOpenChange={setBrowsing} />
    </div>
  )
}
