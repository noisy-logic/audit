import { Tooltip as Base } from "@kobalte/core/tooltip"
import { createSignal, mergeProps, onCleanup, Show, type JSX } from "solid-js"
import { passEscapeWhenClosed } from "./escape.ts"
import type { TriggerProps, TriggerRender } from "./polymorphic.ts"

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
  const [open, setOpen] = createSignal(false)
  // Once the control is used (it opened a dialog, a menu), its label would only cover what came:
  // it stays closed until the pointer leaves the control or focus moves away and back. While the
  // control holds a menu or a popover open (`aria-expanded`), it stays closed too.
  let used = false
  let trigger: HTMLElement | undefined
  const expanded = () => trigger?.getAttribute("aria-expanded") === "true"
  const watch = (element: HTMLElement) => {
    trigger = element
    const expansion = new MutationObserver(() => {
      if (expanded()) setOpen(false)
    })
    expansion.observe(element, { attributes: true, attributeFilter: ["aria-expanded"] })
    const use = () => {
      used = true
      setOpen(false)
    }
    const reset = () => {
      used = false
    }
    element.addEventListener("click", use)
    element.addEventListener("pointerleave", reset)
    element.addEventListener("blur", reset)
    onCleanup(() => {
      expansion.disconnect()
      element.removeEventListener("click", use)
      element.removeEventListener("pointerleave", reset)
      element.removeEventListener("blur", reset)
    })
  }
  return (
    <Base
      open={open()}
      openDelay={500}
      closeDelay={0}
      skipDelayDuration={SKIP_DELAY_MS}
      placement={props.placement ?? "top"}
      gutter={6}
      onOpenChange={(next) => {
        if (next && (used || expanded())) return
        if (next) setInstant(performance.now() - lastClosed < SKIP_DELAY_MS)
        else lastClosed = performance.now()
        setOpen(next)
      }}
    >
      <Base.Trigger
        as={(trigger: TriggerProps) =>
          props.trigger(
            mergeProps(trigger, {
              ref: (element: HTMLElement) => {
                trigger.ref?.(element)
                watch(element)
              },
            }),
          )
        }
      />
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
