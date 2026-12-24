import { createContext, useContext, useMemo, type ReactNode } from "react"
import { usePresence } from "../../lib/realtime.ts"

const OnlineContext = createContext<ReadonlySet<string>>(new Set())

/**
 * Joins the workspace presence scope once for the whole Chat area, so the channel list, headers
 * and member lists can show who is in Chat right now without each one joining the scope again.
 * Only Chat joins this scope, so "online" means "has Chat open", and the labels say so.
 */
export function ChatPresenceProvider({ children }: { readonly children: ReactNode }) {
  const viewers = usePresence("workspace")
  const online = useMemo(() => new Set(viewers.map((viewer) => viewer.userId)), [viewers])
  return <OnlineContext value={online}>{children}</OnlineContext>
}

/** People with Chat open right now (inside `ChatPresenceProvider`). */
export const useOnline = (): ReadonlySet<string> => useContext(OnlineContext)

/** The small presence dot on an avatar or a direct-message row. */
export function PresenceDot({
  online,
  className = "",
}: {
  readonly online: boolean
  readonly className?: string
}) {
  return (
    <span
      aria-hidden
      className={`inline-block size-2 shrink-0 rounded-full ${online ? "bg-success" : "border border-control bg-transparent"} ${className}`}
    />
  )
}
