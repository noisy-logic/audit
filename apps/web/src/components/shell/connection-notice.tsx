import { useLingui } from "@lingui/react/macro"
import { CloudOff, Wifi } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { announce } from "@audit/web-core/announce"
import { useOnline } from "../../lib/connection.ts"

/** How long "Back online" stays after the connection returns. */
const BACK_MS = 4000

/**
 * A quiet pill at the bottom of the frame while the app cannot reach the server, and a short
 * "Back online" when it can again. Each change is announced once through the live region.
 */
export function ConnectionNotice() {
  const { t } = useLingui()
  const online = useOnline()
  const [shown, setShown] = useState(online)
  const [back, setBack] = useState(false)
  // A change of connection, noticed while rendering: "Back online" only follows an offline spell.
  if (shown !== online) {
    setShown(online)
    setBack(online)
  }
  const announced = useRef(online)

  useEffect(() => {
    if (announced.current === online) return
    announced.current = online
    announce(
      online
        ? t`Back online.`
        : t`You are offline. Changes will not save until the connection is back.`,
    )
  }, [online, t])

  useEffect(() => {
    if (!back) return
    const timer = window.setTimeout(() => setBack(false), BACK_MS)
    return () => window.clearTimeout(timer)
  }, [back])

  if (online && !back) return null
  const Icon = online ? Wifi : CloudOff
  return (
    <div
      data-connection={online ? "back" : "offline"}
      className="pointer-events-none fixed inset-x-0 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-50 flex justify-center px-4 md:bottom-4"
    >
      <p className="flex max-w-md items-center gap-2 rounded-full border border-hairline bg-surface px-3 py-1.5 text-sm text-fg shadow-popup">
        <Icon
          aria-hidden="true"
          className={`size-4 shrink-0 ${online ? "text-success" : "text-fg-muted"}`}
        />
        {online
          ? t`Back online.`
          : t`You are offline. Changes will not save until the connection is back.`}
      </p>
    </div>
  )
}
