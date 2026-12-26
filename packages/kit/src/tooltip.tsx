import { Tooltip as Base } from "@kobalte/core/tooltip"
import { createSignal, Show, type JSX } from "solid-js"
import { passEscapeWhenClosed } from "./escape.ts"
import type { TriggerRender } from "./polymorphic.ts"

export type TooltipProps = {
  content: JSX.Element
  /** Keyboard hint after the text. */
  shortcut?: string | undefined
  trigger: TriggerRender
  placement?: "top" | "bottom" | "left" | "right"
}

/** How long after one tooltip closes the next opens at once (Kobalte's skip delay). */
const SKIP_DELAY_MS = 300
/** When the last tooltip closed, shared by every tooltip. */
let lastClosed = Number.NEGATIVE_INFINITY

/**
 * A short label for a control that has no visible text. Opens after 500 ms, then at once while
 * the pointer moves between controls; it never holds anything the control's name does not. One
 * that opens at once appears without its grow-in, so moving along a toolbar does not flicker.
 */
export const Tooltip = (props: TooltipProps) => {
  const [instant, setInstant] = createSignal(false)
  return (
    <Base
      openDelay={500}
      closeDelay={0}
      skipDelayDuration={SKIP_DELAY_MS}
      placement={props.placement ?? "top"}
      gutter={6}
      onOpenChange={(open) => {
        if (open) setInstant(performance.now() - lastClosed < SKIP_DELAY_MS)
        else lastClosed = performance.now()
      }}
    >
      <Base.Trigger as={(trigger: object) => props.trigger(trigger)} />
      <Base.Portal>
        <Base.Content
          {...passEscapeWhenClosed()}
          data-instant={instant() || undefined}
          class="z-50 flex max-w-prose items-center gap-2 rounded-md bg-fg-strong px-2 py-1 text-xs font-medium text-surface popup-motion"
        >
          {props.content}
          <Show when={props.shortcut}>
            <kbd class="font-sans text-xs opacity-70 pointer-coarse:hidden">{props.shortcut}</kbd>
          </Show>
        </Base.Content>
      </Base.Portal>
    </Base>
  )
}
