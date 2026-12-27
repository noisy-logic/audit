import { cx, page } from "@audit/kit/recipes.ts"
import { Skeleton } from "@audit/kit/skeleton"
import { For } from "solid-js"

/**
 * The outline of a page of rows (home, the inbox, search) while its first load is on its way: a
 * title, then rows, so nothing moves when the content arrives.
 */
export const RowsSkeleton = (props: { width?: "home" }) => (
  <div
    aria-busy="true"
    class={cx(
      page.frame,
      "flex flex-col gap-6",
      props.width === "home" ? "mx-auto max-w-250" : page.directory,
    )}
  >
    <Skeleton class="h-9 w-64" />
    <div class="flex flex-col gap-3">
      <For each={[0, 1, 2, 3, 4, 5]}>{() => <Skeleton class="h-8 w-full" />}</For>
    </div>
  </div>
)
