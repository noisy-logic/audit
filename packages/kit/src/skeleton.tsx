import { For } from "solid-js"
import { cx } from "./recipes.ts"

/** A placeholder shaped like the content that is loading; a 1.5 s shimmer, still with reduced motion. */
export const Skeleton = (props: { class?: string; round?: boolean }) => (
  <span
    class={cx(
      "block skeleton",
      props.round ? "rounded-full" : "rounded-md",
      props.class ?? "h-4 w-full",
    )}
    aria-hidden="true"
  />
)

/** Lines of text loading: the last line shorter, as text usually is. */
export const SkeletonText = (props: { lines?: number; class?: string }) => (
  <span class={cx("flex flex-col gap-2", props.class)} aria-hidden="true">
    <For each={Array.from({ length: props.lines ?? 3 }, (_, index) => index)}>
      {(index) => (
        <Skeleton class={cx("h-3", index === (props.lines ?? 3) - 1 ? "w-3/5" : "w-full")} />
      )}
    </For>
  </span>
)
