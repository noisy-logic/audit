import ArrowRight from "lucide-solid/icons/arrow-right"
import { Show, splitProps, type JSX } from "solid-js"
import { card, cx, iconButton, layer } from "./recipes.ts"

export type LayerCardProps = {
  /** The header strip: the topic, 14 px medium muted. */
  title?: JSX.Element
  /** Content at the end of the header (a count, a menu). */
  action?: JSX.Element
  /** A trailing "→" link in the header. */
  href?: string
  hrefLabel?: string
  /** Footer under the panel, on the tray (a Save button, "Showing N of M"). */
  footer?: JSX.Element
  /** Removes the panel padding (tables, lists of rows). */
  flush?: boolean
  class?: string
  panelClass?: string
  children: JSX.Element
  /** Heading level of the title in the page outline. */
  level?: 2 | 3
}

/**
 * The main surface: an `elevated` tray with a header strip holding a white panel. Never nest one
 * in another; inside a panel use rows, a table or a single card.
 */
export const LayerCard = (props: LayerCardProps) => (
  <section class={cx(layer.tray, "flex min-w-0 flex-col", props.class)}>
    <Show when={props.title !== undefined || props.action !== undefined}>
      <header class={layer.header}>
        <Show when={props.title}>
          {props.level === 3 ? (
            <h3 class="min-w-0 truncate">{props.title}</h3>
          ) : (
            <h2 class="min-w-0 truncate">{props.title}</h2>
          )}
        </Show>
        <div class="ms-auto flex min-w-0 items-center gap-2">
          {props.action}
          <Show when={props.href}>
            <a
              href={props.href}
              class={cx(iconButton("ghost", "sm"), "-me-1.5 text-fg-subtle hover:text-fg")}
              aria-label={props.hrefLabel}
            >
              <ArrowRight size={16} aria-hidden="true" />
            </a>
          </Show>
        </div>
      </header>
    </Show>
    <div class={cx(layer.panel, "min-w-0", !props.flush && "p-4 pe-3", props.panelClass)}>
      {props.children}
    </div>
    <Show when={props.footer}>
      <footer class="flex min-h-10 flex-wrap items-center gap-2 px-4 py-2 text-xs text-fg-subtle">
        {props.footer}
      </footer>
    </Show>
  </section>
)

export type CardProps = JSX.HTMLAttributes<HTMLDivElement> & { interactive?: boolean }

/** A single card: white, `line` ring, the smallest shadow (board cards, store tiles). */
export const Card = (props: CardProps) => {
  const [local, rest] = splitProps(props, ["class", "interactive"])
  return (
    <div
      data-slot="card"
      {...rest}
      class={cx(card, local.interactive && "hover:bg-tint", local.class)}
    />
  )
}
