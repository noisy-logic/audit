import CircleAlert from "lucide-solid/icons/circle-exclamation-point"
import Copy from "lucide-solid/icons/copy"
import { createSignal, Show, type JSX } from "solid-js"
import { Dynamic } from "solid-js/web"
import { Button, type Icon } from "./button.tsx"
import { cx } from "./recipes.ts"
import { useStrings } from "./strings.tsx"

export type EmptyStateProps = {
  icon?: Icon
  title: JSX.Element
  description?: JSX.Element
  /** A command to copy (`audit components add mail`). */
  command?: string
  /** Buttons, primary last. */
  actions?: JSX.Element
  size?: "sm" | "base" | "lg"
  /**
   * The whole page is this state (not found, no access): the title is the page's `h1`, and it
   * takes focus after a navigation (`data-route-focus`).
   */
  page?: boolean
  class?: string
}

const sizes = {
  sm: "gap-3 px-6 py-6",
  base: "gap-4 px-8 py-10",
  lg: "gap-5 px-10 py-12",
}

/**
 * Nothing here yet: a quiet glyph, a title and a line, centred in the room it has, with no box
 * around them (the shape Mail's empty panes set). Inside a section, a plain line says it instead.
 */
export const EmptyState = (props: EmptyStateProps) => {
  const strings = useStrings()
  const [copied, setCopied] = createSignal(false)
  return (
    <div
      class={cx(
        "flex flex-col items-center text-center max-sm:px-6",
        sizes[props.size ?? "base"],
        props.class,
      )}
    >
      <Show when={props.icon}>
        {(icon) => {
          const Glyph = icon()
          return <Glyph size={32} stroke-width={1.5} aria-hidden="true" class="text-fg-subtle" />
        }}
      </Show>
      <div class="flex max-w-prose flex-col gap-1.5">
        <Dynamic
          component={props.page ? "h1" : "h2"}
          tabIndex={props.page ? -1 : undefined}
          data-route-focus={props.page ? "" : undefined}
          class={cx(
            "font-semibold text-fg-strong text-balance outline-none",
            props.page ? "text-lg" : "text-base",
          )}
        >
          {props.title}
        </Dynamic>
        <Show when={props.description}>
          <p class="text-base text-fg-subtle text-balance">{props.description}</p>
        </Show>
      </div>
      <Show when={props.command}>
        {(command) => (
          <div class="flex h-10 w-full max-w-prose items-center gap-2 rounded-lg bg-elevated ps-3 pe-1 font-mono text-sm text-fg ring-1 ring-inset ring-line">
            <code class="min-w-0 flex-1 truncate text-start">{command()}</code>
            <Button
              size="sm"
              variant="ghost"
              icon={Copy}
              onClick={() => {
                void navigator.clipboard?.writeText(command())
                setCopied(true)
                setTimeout(() => setCopied(false), 1500)
              }}
            >
              <span aria-live="polite">{copied() ? strings.copied : strings.copy}</span>
            </Button>
          </div>
        )}
      </Show>
      <Show when={props.actions}>
        <div class="flex flex-wrap justify-center gap-2">{props.actions}</div>
      </Show>
    </div>
  )
}

export type ErrorStateProps = {
  title: JSX.Element
  description?: JSX.Element
  onRetry?: () => void
  class?: string
  size?: "sm" | "base" | "lg"
  /** The whole page: see `EmptyStateProps.page`. */
  page?: boolean
}

/** A page or panel that failed to load: the empty-state panel with "Try again". */
export const ErrorState = (props: ErrorStateProps) => {
  const strings = useStrings()
  return (
    <div role="alert" class={props.class}>
      <EmptyState
        icon={CircleAlert}
        page={props.page}
        size={props.size}
        title={props.title}
        description={props.description}
        actions={
          <Show when={props.onRetry}>
            <Button onClick={() => props.onRetry?.()}>{strings.tryAgain}</Button>
          </Show>
        }
      />
    </div>
  )
}
