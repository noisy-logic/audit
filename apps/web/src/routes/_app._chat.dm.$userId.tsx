import { useEffect, useState } from "react"
import { Trans } from "@lingui/react/macro"
import { useQueryClient } from "@tanstack/react-query"
import { createFileRoute, useNavigate } from "@tanstack/react-router"
import type { UserId } from "@audit/domain/ids"
import { Spinner } from "@audit/ui/spinner.tsx"
import { callApi } from "@audit/web-core/api"
import { chatKeys } from "@audit/web-core/chat/queries"
import { ErrorMessage } from "../components/feedback.tsx"

export const Route = createFileRoute("/_app/_chat/dm/$userId")({
  component: DmRoute,
})

/** Opens (or reuses) the direct message with a person, then replaces the URL with the channel. */
function DmRoute() {
  const { userId } = Route.useParams()
  const [attempt, setAttempt] = useState(0)
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-surface">
      <div className="h-12 shrink-0 border-b border-hairline" />
      <div className="m-auto w-full max-w-md p-4">
        <OpenDm
          key={`${userId}:${attempt}`}
          userId={userId as UserId}
          onRetry={() => setAttempt((count) => count + 1)}
        />
      </div>
    </div>
  )
}

function OpenDm({ userId, onRetry }: { readonly userId: UserId; readonly onRetry: () => void }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [error, setError] = useState<unknown>(null)

  useEffect(() => {
    let active = true
    callApi((api) => api.chat.openDm({ payload: { userIds: [userId] } }))
      .then(async (channel) => {
        await queryClient.invalidateQueries({ queryKey: chatKeys.channels })
        if (active) {
          void navigate({ to: "/c/$channelId", params: { channelId: channel.id }, replace: true })
        }
      })
      .catch((caught: unknown) => {
        if (active) setError(caught)
      })
    return () => {
      active = false
    }
  }, [userId, navigate, queryClient])

  if (error !== null) return <ErrorMessage error={error} onRetry={onRetry} />
  return (
    <p className="flex items-center justify-center gap-2 text-sm text-fg-muted">
      <Spinner />
      <Trans>Opening conversation…</Trans>
    </p>
  )
}
