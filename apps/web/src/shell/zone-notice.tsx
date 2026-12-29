/**
 * Says once, in a quiet line, that this device's clock is in another zone than the profile's,
 * which every time on every page follows: switch the profile to this device's zone, or keep it.
 * The answer is kept on this device; another trip asks again.
 */
import { deviceZone, zoneMismatch } from "@audit/web-core/time"
import { Show, Suspense } from "solid-js"
import { lazy } from "../lib/lazy.ts"

// Few people are away from their profile's zone: the line's code loads only for them.
const ZoneLine = lazy(() => import("./zone-line.tsx"))

/**
 * The zone and the profile are both known when the page first draws, so the line's row is held
 * from then on, as tall as the line (its small buttons, 44 px under a coarse pointer): the page
 * does not move down when the line's code arrives.
 */
const ZoneRow = () => (
  <div aria-hidden="true" class="border-b border-hairline py-1">
    <div class="h-6.5 pointer-coarse:h-11" />
  </div>
)

export const ZoneNotice = (props: { readonly zone: string }) => (
  <Show when={zoneMismatch(props.zone, deviceZone())}>
    <Suspense fallback={<ZoneRow />}>
      <ZoneLine zone={props.zone} />
    </Suspense>
  </Show>
)
