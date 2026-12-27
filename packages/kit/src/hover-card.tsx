import { HoverCard as Base } from "@kobalte/core/hover-card"
import type { JSX } from "solid-js"
import { passEscapeWhenClosed } from "./escape.ts"
import type { TriggerRender } from "./polymorphic.ts"
import { cx, popup } from "./recipes.ts"

export type HoverCardProps = {
  /** A link, rendered with the props given (spread them on the `<a>`). */
  trigger: TriggerRender
  /** What the link leads to, read only; it holds nothing the link does not already lead to. */
  children: JSX.Element
  class?: string
}

/**
 * A preview of where a link goes, shown after the pointer rests on it or the link has focus;
 * leaving, blurring or Escape closes it. Focus stays on the link: the preview is a glance, the
 * link itself is the way there. Not on touch, where a tap follows the link.
 */
export const HoverCard = (props: HoverCardProps) => {
  const closed = passEscapeWhenClosed()
  return (
    <Base openDelay={500} closeDelay={200} placement="bottom-start" gutter={6}>
      <Base.Trigger as={(trigger: object) => props.trigger(trigger)} />
      <Base.Portal>
        <Base.Content
          ref={closed.ref}
          onEscapeKeyDown={closed.onEscapeKeyDown}
          class={cx(popup, "w-80 max-w-(--kb-popper-content-available-width) p-3", props.class)}
        >
          {props.children}
        </Base.Content>
      </Base.Portal>
    </Base>
  )
}
