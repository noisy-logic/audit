/**
 * Says once, in a quiet line, that this device's clock is in another zone than the profile's,
 * which every time on every page follows: switch the profile to this device's zone, or keep it.
 * The answer is kept on this device; another trip asks again.
 */
import { deviceZone, zoneMismatch } from "@audit/web-core/time"
import { lazy, Show, Suspense } from "solid-js"

// Few people are away from their profile's zone: the line's code loads only for them.
const ZoneLine = lazy(() => import("./zone-line.tsx"))

export const ZoneNotice = (props: { readonly zone: string }) => (
  <Show when={zoneMismatch(props.zone, deviceZone())}>
    <Suspense>
      <ZoneLine zone={props.zone} />
    </Suspense>
  </Show>
)
