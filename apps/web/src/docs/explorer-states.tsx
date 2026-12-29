import { cx } from "@audit/kit/recipes.ts"
import { Skeleton } from "@audit/kit/skeleton"
import { t } from "@lingui/core/macro"
import { For, Show } from "solid-js"

/** The explorer before its tree is in: rows to come, or why they did not. */
export const ExplorerLoading = (props: {
  readonly failed: boolean
  readonly onRetry: () => void
}) => (
  <Show
    when={props.failed}
    fallback={
      <div class="flex flex-col gap-2 px-1 py-2" aria-hidden="true">
        <For each={["w-4/5", "w-3/5", "w-11/12", "w-1/2", "w-2/3"]}>
          {(width) => <Skeleton class={cx("h-4", width)} />}
        </For>
      </div>
    }
  >
    <div class="px-1 py-2 text-sm text-fg-subtle">
      {t`The docs could not be loaded.`}{" "}
      <button type="button" class="underline" onClick={() => props.onRetry()}>
        {t`Try again`}
      </button>
    </div>
  </Show>
)

/** No docs in this tree: one line, the middle of the screen holds its empty state. */
export const ExplorerEmpty = () => (
  <p class="px-1 py-2 text-sm text-fg-subtle">{t`No docs here yet.`}</p>
)
