import { useLingui } from "@lingui/react/macro"
import { useRouter, type ErrorComponentProps } from "@tanstack/react-router"
import { CloudOff } from "lucide-react"
import { useEffect, useEffectEvent, useSyncExternalStore } from "react"
import { isChunkError } from "@audit/web-core/app-update"
import { isOnline, subscribeOnline } from "@audit/web-core/connection"
import { EmptyState, ErrorMessage } from "./feedback.tsx"

/** Files already asked for a second time without the person asking, so a missing one is not asked for forever. */
const retried = new Set<string>()

interface Preloadable {
  readonly preload?: () => Promise<unknown> | undefined
}

/**
 * What a page shows instead of itself when it fails. A page whose code could not be downloaded
 * says so and opens on its own once the app is back online; the rest of the app, and edits other
 * docs still hold, stay as they are.
 */
export function RouteError({ error, reset }: ErrorComponentProps) {
  const { t } = useLingui()
  const router = useRouter()
  const online = useSyncExternalStore(subscribeOnline, isOnline)
  const missing = isChunkError(error)

  const retry = async () => {
    // The router keeps a failed import: ask for the code of the pages on screen again.
    await Promise.all(
      router.state.matches.map((match) =>
        (
          router.routesById[match.routeId].options.component as Preloadable | undefined
        )?.preload?.(),
      ),
    )
    reset()
  }

  const retryOnce = useEffectEvent(() => {
    if (!missing) return
    if (!online) {
      retried.delete(error.message)
    } else if (!retried.has(error.message)) {
      retried.add(error.message)
      void retry()
    }
  })
  useEffect(() => retryOnce(), [online])

  if (missing && !online) {
    return (
      <EmptyState
        icon={CloudOff}
        title={t`This page is not available offline.`}
        description={t`It opens once you are back online.`}
      />
    )
  }
  return <ErrorMessage error={error} onRetry={() => void retry()} />
}
