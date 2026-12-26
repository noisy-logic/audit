import { Show, splitProps, type JSX } from "solid-js"
import { badge, cx, dashedPill, dotTones, type Tone } from "./recipes.ts"

export type BadgeProps = JSX.HTMLAttributes<HTMLSpanElement> & {
  tone?: Tone
  /** A status dot before the text. */
  dot?: boolean
  /** The dashed pill of sidebar "New" and "Beta" marks. */
  dashed?: boolean
}

/** A pill: 20 px, 12 px medium, tinted by tone. */
export const Badge = (props: BadgeProps) => {
  const [local, rest] = splitProps(props, ["tone", "dot", "dashed", "class", "children"])
  return (
    <span {...rest} class={cx(local.dashed ? dashedPill : badge(local.tone), local.class)}>
      <Show when={local.dot}>
        <span
          class={cx("size-1.5 rounded-full", dotTones[local.tone ?? "neutral"])}
          aria-hidden="true"
        />
      </Show>
      {local.children}
    </span>
  )
}

export type StatusDotProps = {
  tone: Tone
  /** The state in words: the dot alone is colour only. */
  label: string
  /** Shows the label next to the dot instead of only to screen readers. */
  showLabel?: boolean
  /** A soft pulse for live states ("Deploying"); off with reduced motion. */
  pulse?: boolean
}

export const StatusDot = (props: StatusDotProps) => (
  <span class="inline-flex items-center gap-1.5 text-base text-fg">
    <span class="relative flex size-2 shrink-0" aria-hidden="true">
      <Show when={props.pulse}>
        <span
          class={cx(
            "absolute inset-0 animate-ping rounded-full opacity-60 motion-reduce:hidden",
            dotTones[props.tone],
          )}
        />
      </Show>
      <span class={cx("relative size-2 rounded-full", dotTones[props.tone])} />
    </span>
    <span class={props.showLabel ? undefined : "sr-only"}>{props.label}</span>
  </span>
)
