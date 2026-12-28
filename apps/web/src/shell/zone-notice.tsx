/**
 * Says once, in a quiet line, that this device's clock is in another zone than the profile's,
 * which every time on every page follows: switch the profile to this device's zone, or keep it.
 * The answer is kept on this device; another trip asks again.
 */
import { Button } from "@audit/kit/button"
import { callApi } from "@audit/web-core/api"
import { keys } from "@audit/web-core/queries"
import {
  deviceZone,
  formatTime,
  keepProfileZone,
  zoneMismatch,
  zoneName,
} from "@audit/web-core/time"
import { toast } from "@audit/web-core/toast"
import { t } from "@lingui/core/macro"
import { useQueryClient } from "@tanstack/solid-query"
import { createSignal, Show } from "solid-js"

export const ZoneNotice = (props: { readonly zone: string }) => {
  const queryClient = useQueryClient()
  const device = deviceZone()
  const [answered, setAnswered] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  const shown = () => !answered() && zoneMismatch(props.zone, device)
  const now = new Date()
  const keep = () => {
    keepProfileZone(props.zone, device)
    setAnswered(true)
  }
  const switchZone = async () => {
    setBusy(true)
    try {
      await callApi((api) => api.me.updateProfile({ payload: { timezone: device } }))
      await queryClient.invalidateQueries({ queryKey: keys.session })
      setAnswered(true)
      toast({ tone: "success", title: t`Times are now shown in ${zoneName(device)}.` })
    } catch {
      toast({ tone: "error", title: t`Could not change your time zone. Try again.` })
    } finally {
      setBusy(false)
    }
  }
  return (
    <Show when={shown()}>
      <section
        aria-label={t`Time zone`}
        class="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-hairline px-4 py-1.5 text-sm text-fg-subtle"
      >
        <p class="min-w-0 flex-1">
          {t`Times are shown in ${zoneName(props.zone)} (${formatTime(now, props.zone)}), your profile's time zone. This device is in ${zoneName(device)} (${formatTime(now, device)}).`}
        </p>
        <div class="flex gap-2">
          <Button size="sm" variant="ghost" onClick={keep} disabled={busy()}>
            {t`Keep ${zoneName(props.zone)}`}
          </Button>
          <Button size="sm" loading={busy()} onClick={() => void switchZone()}>
            {t`Use ${zoneName(device)}`}
          </Button>
        </div>
      </section>
    </Show>
  )
}
