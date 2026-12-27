import { t } from "@lingui/core/macro"
import CloudOff from "lucide-solid/icons/cloud-off"
import Wifi from "lucide-solid/icons/wifi"
import { createEffect, createSignal, on, onCleanup, Show } from "solid-js"
import { useOnline } from "../lib/reactive.ts"

/** How long "Back online" stays after the connection returns. */
const BACK_MS = 3000

/**
 * Says when the server cannot be reached, and briefly when it can again. A floating pill, so the
 * page under it never moves; pages that write turn read-only meanwhile.
 */
export const ConnectionNotice = () => {
  const online = useOnline()
  const [back, setBack] = createSignal(false)
  let timer: number | undefined
  createEffect(
    on(online, (now, before) => {
      window.clearTimeout(timer)
      setBack(now && before === false)
      if (now) timer = window.setTimeout(() => setBack(false), BACK_MS)
    }),
  )
  onCleanup(() => window.clearTimeout(timer))
  return (
    <div
      role="status"
      class="pointer-events-none fixed inset-x-0 bottom-20 z-40 flex justify-center md:bottom-6"
    >
      <Show when={!online() || back()}>
        <p class="pointer-events-auto flex items-center gap-2 rounded-full bg-fg-strong px-3.5 py-2 text-sm font-medium text-surface shadow-lg toast-motion">
          <Show
            when={online()}
            fallback={
              <>
                <CloudOff size={14} aria-hidden="true" />
                {t`You are offline. Changes can't be saved until the connection is back.`}
              </>
            }
          >
            <Wifi size={14} aria-hidden="true" />
            {t`Back online`}
          </Show>
        </p>
      </Show>
    </div>
  )
}
