import { Tooltip as Base } from "@kobalte/core/tooltip"
import { Show, type JSX } from "solid-js"
import type { TriggerRender } from "./polymorphic.ts"

export type TooltipProps = {
  content: JSX.Element
  /** Keyboard hint after the text. */
  shortcut?: string | undefined
  trigger: TriggerRender
  placement?: "top" | "bottom" | "left" | "right"
}

/**
 * A short label for a control that has no visible text. Opens after 500 ms, then at once while
 * the pointer moves between controls; it never holds anything the control's name does not.
 */
export const Tooltip = (props: TooltipProps) => (
  <Base
    openDelay={500}
    closeDelay={0}
    skipDelayDuration={300}
    placement={props.placement ?? "top"}
    gutter={6}
  >
    <Base.Trigger as={(trigger: object) => props.trigger(trigger)} />
    <Base.Portal>
      <Base.Content class="z-50 flex max-w-prose items-center gap-2 rounded-md bg-fg-strong px-2 py-1 text-xs font-medium text-surface popup-motion">
        {props.content}
        <Show when={props.shortcut}>
          <kbd class="font-sans text-xs opacity-70">{props.shortcut}</kbd>
        </Show>
      </Base.Content>
    </Base.Portal>
  </Base>
)
