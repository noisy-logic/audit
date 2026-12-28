import { cx, link } from "@audit/kit/recipes.ts"
import ChevronRight from "lucide-solid/icons/chevron-right"
import { type JSX, Show } from "solid-js"

/** A section: a quiet heading with an optional count and a link to the page that has it all. */
export const Section = (props: {
  title: string
  /** A number, or a short count in words ("105 open") where a bare number would be unclear. */
  count?: number | string
  countLabel?: string
  more?: { href: string; label: string }
  children: JSX.Element
}) => (
  <section aria-label={props.title} class="flex min-w-0 flex-col gap-1">
    <div class="flex min-h-8 items-center gap-2">
      <h2 class="text-base font-medium text-fg-subtle">{props.title}</h2>
      <Show when={props.count}>
        {(count) => (
          <span class="text-sm text-fg-subtle tabular-nums">
            <span aria-hidden="true">{count()}</span>
            <span class="sr-only">{props.countLabel}</span>
          </span>
        )}
      </Show>
      <Show when={props.more}>
        {(more) => (
          <a
            href={more().href}
            class={cx(link, "ms-auto inline-flex items-center gap-0.5 text-sm")}
          >
            {more().label}
            <ChevronRight size={14} aria-hidden="true" class="rtl:rotate-180" />
          </a>
        )}
      </Show>
    </div>
    {props.children}
  </section>
)

/** A line in place of rows: nothing to show, or how many more there are. */
export const Quiet = (props: { children: JSX.Element }) => (
  <p class="py-2 text-base text-fg-subtle">{props.children}</p>
)
