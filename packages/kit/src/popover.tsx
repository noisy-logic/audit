import { Popover as Base } from "@kobalte/core/popover"
import { Show, type JSX } from "solid-js"
import { passEscapeWhenClosed } from "./escape.ts"
import type { TriggerRender } from "./polymorphic.ts"
import { keepKeysPressedOutside } from "./pressed-keys.ts"
import { cx, popup } from "./recipes.ts"
import { createTriggerFocus } from "./return-focus.ts"

export type PopoverProps = {
  trigger: TriggerRender
  /** Names the popover for screen readers and shows as its heading. */
  title?: JSX.Element
  /** Names a popover without a title, for screen readers. */
  label?: string
  children: JSX.Element
  placement?: "bottom-start" | "bottom-end" | "bottom" | "top" | "right-start"
  open?: boolean
  onOpenChange?: (open: boolean) => void
  class?: string
}

/** Non-modal content anchored to a trigger: Escape and outside clicks close it, focus returns. */
export const Popover = (props: PopoverProps) => {
  const closed = passEscapeWhenClosed()
  const back = createTriggerFocus()
  return (
    <Base
      placement={props.placement ?? "bottom-start"}
      gutter={4}
      open={props.open}
      onOpenChange={props.onOpenChange}
    >
      <Base.Trigger ref={back.ref} as={(trigger: object) => props.trigger(trigger)} />
      <Base.Portal>
        <Base.Content
          ref={(element: HTMLElement) => {
            closed.ref(element)
            keepKeysPressedOutside(element)
          }}
          onEscapeKeyDown={closed.onEscapeKeyDown}
          onInteractOutside={back.onInteractOutside}
          onCloseAutoFocus={back.onCloseAutoFocus}
          // A top layer for the screen reader too: inside a dialog, which hides what is outside
          // it, a picker would be there for the eye only.
          data-kb-top-layer=""
          aria-label={props.title ? undefined : props.label}
          class={cx(popup, "p-3 max-w-(--kb-popper-content-available-width)", props.class)}
        >
          <Show when={props.title}>
            <Base.Title class="mb-2 text-base font-semibold text-fg-strong">
              {props.title}
            </Base.Title>
          </Show>
          {props.children}
        </Base.Content>
      </Base.Portal>
    </Base>
  )
}
