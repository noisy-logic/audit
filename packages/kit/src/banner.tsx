import CircleAlert from "lucide-solid/icons/circle-exclamation-point"
import CircleCheck from "lucide-solid/icons/circle-check"
import Info from "lucide-solid/icons/info"
import TriangleAlert from "lucide-solid/icons/triangle-exclamation-point"
import X from "lucide-solid/icons/x"
import { Show, type JSX } from "solid-js"
import { cx, iconButton, type Tone } from "./recipes.ts"
import { useStrings } from "./strings.tsx"

const looks: Record<Exclude<Tone, "neutral">, { class: string; icon: typeof Info }> = {
  info: { class: "bg-info-tint", icon: Info },
  success: { class: "bg-success-tint", icon: CircleCheck },
  warning: { class: "bg-warning-tint", icon: TriangleAlert },
  danger: { class: "bg-danger-tint", icon: CircleAlert },
}

export type BannerProps = {
  tone?: Exclude<Tone, "neutral">
  title?: JSX.Element
  children: JSX.Element
  /** A link or button at the end. */
  action?: JSX.Element
  onDismiss?: () => void
  class?: string
}

/** An announcement at the top of a page: 8 px radius, 16×12 px padding, 14 px, dismissible. */
export const Banner = (props: BannerProps) => {
  const strings = useStrings()
  const look = () => looks[props.tone ?? "info"]
  return (
    <div
      role={props.tone === "danger" || props.tone === "warning" ? "alert" : "status"}
      class={cx(
        "flex items-start gap-3 rounded-lg px-4 py-3 text-base text-fg",
        look().class,
        props.class,
      )}
    >
      {(() => {
        const Glyph = look().icon
        return (
          <Glyph
            size={16}
            aria-hidden="true"
            class={cx("mt-0.5 shrink-0", tones[props.tone ?? "info"])}
          />
        )
      })()}
      <div class="min-w-0 flex-1">
        <Show when={props.title}>
          <p class="font-medium text-fg-strong">{props.title}</p>
        </Show>
        <div class={props.title ? "text-fg" : undefined}>{props.children}</div>
      </div>
      <Show when={props.action}>
        <div class="shrink-0 self-center">{props.action}</div>
      </Show>
      <Show when={props.onDismiss}>
        <button
          type="button"
          class={cx(iconButton("ghost", "sm"), "-my-1 -me-1.5")}
          aria-label={strings.dismiss}
          onClick={() => props.onDismiss?.()}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </Show>
    </div>
  )
}

// Literal class names, so Tailwind finds them.
const tones: Record<Exclude<Tone, "neutral">, string> = {
  info: "text-info",
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
}
