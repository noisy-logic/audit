/** The line of `zone-notice.tsx`, for a device in another zone than the profile's. */
import { Button } from "@audit/kit/button"
import { callApi } from "@audit/web-core/api"
import { keys } from "@audit/web-core/queries"
import { deviceZone, formatTime, keepProfileZone, zoneName } from "@audit/web-core/time"
import { toast } from "@audit/web-core/toast"
import { t } from "@lingui/core/macro"
import { useQueryClient } from "@tanstack/solid-query"
import { createSignal, Show } from "solid-js"

const ZoneLine = (props: { readonly zone: string }) => {
  const queryClient = useQueryClient()
  const device = deviceZone()
  const [answered, setAnswered] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  const now = new Date()
  let line: HTMLElement | undefined
  // Answered, the line goes: focus on one of its buttons goes to the page's content, never to
  // the page itself.
  const answer = () => {
    if (line?.contains(document.activeElement) === true)
      document.getElementById("main")?.focus({ preventScroll: true })
    setAnswered(true)
  }
  const keep = () => {
    keepProfileZone(props.zone, device)
    answer()
  }
  const switchZone = async () => {
    setBusy(true)
    try {
      await callApi((api) => api.me.updateProfile({ payload: { timezone: device } }))
      await queryClient.invalidateQueries({ queryKey: keys.session })
      answer()
      toast({ tone: "success", title: t`Times are now shown in ${zoneName(device)}.` })
    } catch {
      toast({ tone: "error", title: t`Could not change your time zone. Try again.` })
    } finally {
      setBusy(false)
    }
  }
  return (
    <Show when={!answered()}>
      {/* One line at every width, ending in its answers: on a phone or at 400 % zoom it leaves
          the page its room. The whole story (both clocks) is the line's tooltip. */}
      <section
        ref={(element) => (line = element)}
        aria-label={t`Time zone`}
        class="flex items-center gap-2 border-b border-hairline py-1 ps-4 pe-3 text-sm text-fg-subtle md:ps-8 lg:ps-10"
      >
        <p
          class="min-w-0 truncate"
          title={t`Times are shown in ${zoneName(props.zone)} (${formatTime(now, props.zone)}), your profile's time zone. This device is in ${zoneName(device)} (${formatTime(now, device)}).`}
        >
          {t`Times in ${zoneName(props.zone)}. Use ${zoneName(device)}?`}
        </p>
        {/* Named in full, starting with the word shown, so speaking "Yes" still presses it. */}
        <Button
          size="sm"
          loading={busy()}
          aria-label={t`Yes, use ${zoneName(device)}`}
          onClick={() => void switchZone()}
        >
          {t`Yes`}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-label={t`No, keep ${zoneName(props.zone)}`}
          onClick={keep}
          disabled={busy()}
        >
          {t`No`}
        </Button>
      </section>
    </Show>
  )
}

export default ZoneLine
