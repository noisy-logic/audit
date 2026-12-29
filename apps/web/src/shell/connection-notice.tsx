import { cx } from "@audit/kit/recipes.ts"
import { t } from "@lingui/core/macro"
import CloudOff from "lucide-solid/icons/cloud-off"
import Wifi from "lucide-solid/icons/wifi"
import { createEffect, createSignal, on, onCleanup, Show } from "solid-js"
import { useOnline } from "../lib/reactive.ts"

/** How long "Back online" stays after the connection returns. */
const BACK_MS = 3000
/** Space kept between the notice and the element it stays above. */
const CLEARANCE = 8

/** What a page says about the connection while it is shown (see `claimConnectionNotice`). */
export interface NoticeClaim {
  /** What the notice reads offline, when the page's work goes on without the server. */
  readonly offline?: () => string | undefined
  /** The element the notice stays above (the page's composer), when it is laid out. */
  readonly above?: () => HTMLElement | undefined
}

const [claims, setClaims] = createSignal<ReadonlyArray<NoticeClaim>>([])

/**
 * A page tells the notice what it reads offline and what it must not cover, until the page goes.
 * The latest claim that says something wins: a thread opened beside a conversation keeps the
 * notice above its own composer, and the conversation's text.
 */
export const claimConnectionNotice = (claim: NoticeClaim) => {
  setClaims((current) => [...current, claim])
  onCleanup(() => setClaims((current) => current.filter((other) => other !== claim)))
}

/** The offline text of the latest claim that has one. */
const claimedText = () =>
  claims()
    .findLast((claim) => claim.offline?.() !== undefined)
    ?.offline?.()

/**
 * Says when the server cannot be reached, and briefly when it can again. A floating pill, so the
 * page under it never moves; pages that write turn read-only meanwhile, unless they say otherwise.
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
  const shown = () => !online() || back()

  // Over the top of the latest claimed element that is laid out (a hidden one has no box),
  // followed as they grow or the window changes; else at the shell's own place.
  const [lift, setLift] = createSignal<number>()
  createEffect(() => {
    const elements = shown()
      ? claims()
          .flatMap((claim) => claim.above?.() ?? [])
          .toReversed()
      : []
    if (elements.length === 0) return setLift(undefined)
    const place = () => {
      const box = elements
        .map((element) => element.getBoundingClientRect())
        .find((candidate) => candidate.height > 0)
      setLift(box === undefined ? undefined : window.innerHeight - box.top + CLEARANCE)
    }
    place()
    const watch = new ResizeObserver(place)
    for (const element of elements) watch.observe(element)
    window.addEventListener("resize", place)
    onCleanup(() => {
      watch.disconnect()
      window.removeEventListener("resize", place)
    })
  })

  return (
    <div
      role="status"
      class={cx(
        "pointer-events-none fixed inset-x-0 z-40 flex justify-center px-4",
        lift() === undefined && "bottom-20 md:bottom-6",
      )}
      style={lift() === undefined ? undefined : { bottom: `${lift()}px` }}
    >
      <Show when={shown()}>
        <p class="pointer-events-auto flex items-center gap-2 rounded-full bg-fg-strong px-3.5 py-2 text-sm font-medium text-surface shadow-lg toast-motion">
          <Show
            when={online()}
            fallback={
              <>
                <CloudOff size={14} aria-hidden="true" class="shrink-0" />
                {claimedText() ??
                  t`You are offline. Changes can't be saved until the connection is back.`}
              </>
            }
          >
            <Wifi size={14} aria-hidden="true" class="shrink-0" />
            {t`Back online`}
          </Show>
        </p>
      </Show>
    </div>
  )
}
