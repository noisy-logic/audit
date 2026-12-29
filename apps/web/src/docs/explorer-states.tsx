import { EmptyState } from "@audit/kit/empty"
import { cx } from "@audit/kit/recipes.ts"
import { Skeleton } from "@audit/kit/skeleton"
import { t } from "@lingui/core/macro"
import FileText from "lucide-solid/icons/file-text"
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
      {t`The documents could not be loaded.`}{" "}
      <button type="button" class="underline" onClick={() => props.onRetry()}>
        {t`Try again`}
      </button>
    </div>
  </Show>
)

export const ExplorerEmpty = () => (
  <EmptyState
    size="sm"
    icon={FileText}
    title={t`No documents yet`}
    description={t`Create a document or a folder to start.`}
  />
)
