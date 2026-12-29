import type { Member } from "@audit/domain/identity/schema"
import type { TaskId } from "@audit/domain/ids"
import { IconButton } from "@audit/kit/button"
import { cx, link } from "@audit/kit/recipes.ts"
import { taskHref } from "@audit/web-core/entity-links"
import { t } from "@lingui/core/macro"
import ExternalLink from "lucide-solid/icons/external-link"
import X from "lucide-solid/icons/x"
import { Suspense } from "solid-js"
import { TaskById } from "../board/board-panel.tsx"
import { TaskSkeleton } from "../tasks/task-loader.tsx"
import { StayShown } from "../lib/stay-shown.tsx"

/** The task an item is about, beside the list on a wide screen, with a way to its own page. */
export const InboxPane = (props: {
  task: { readonly id: TaskId; readonly slug: string; readonly number: number }
  comment: string | undefined
  members: ReadonlyArray<Member>
  onClose: () => void
}) => (
  <section
    aria-label={t`Opened item`}
    class="hidden min-h-0 min-w-0 flex-1 flex-col overflow-y-auto lg:flex"
  >
    <div class="flex items-center gap-2 border-b border-hairline px-6 py-2">
      <a
        href={taskHref(props.task.slug, props.task.number)}
        class={cx(link, "inline-flex items-center gap-1.5 text-base")}
      >
        <ExternalLink size={14} aria-hidden="true" />
        {t`Open the task's page`}
      </a>
      <IconButton class="ms-auto" icon={X} label={t`Close`} onClick={() => props.onClose()} />
    </div>
    <div class="px-6 py-4">
      <Suspense fallback={<TaskSkeleton />}>
        <StayShown>
          <TaskById
            taskId={props.task.id}
            comment={props.comment}
            members={props.members}
            onTitle={() => {}}
          />
        </StayShown>
      </Suspense>
    </div>
  </section>
)
