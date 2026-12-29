/** On a daily note, under its title: the person's tasks due that day, as in v2.1.0. */
import { clockVars } from "@audit/editor/template-vars"
import { taskName, taskPageHref } from "@audit/web-core/entity-links"
import { myTasksViewQuery } from "@audit/web-core/tasks/mine"
import { t } from "@lingui/core/macro"
import { useQuery } from "@tanstack/solid-query"
import { createMemo, For, Show } from "solid-js"

export const DailyNotePanel = (props: { date: string; timezone: string }) => {
  const tasks = useQuery(() => myTasksViewQuery({}))
  const due = createMemo(() =>
    (tasks.data?.categories ?? [])
      .flatMap((category) => category.tasks)
      .filter(
        (task) => task.dueAt !== null && clockVars(task.dueAt, props.timezone).date === props.date,
      ),
  )
  return (
    <section aria-label={t`This day`} class="mb-4 border-s border-hairline ps-3 text-sm">
      <h2 class="pb-1 text-xs font-semibold text-fg-subtle">{t`Your tasks due this day`}</h2>
      <Show
        when={tasks.isSuccess}
        fallback={
          <p class="text-fg-subtle">
            {tasks.isError ? t`Your tasks could not be loaded.` : t`Loading…`}
          </p>
        }
      >
        <Show when={due().length > 0} fallback={<p class="text-fg-subtle">{t`Nothing due.`}</p>}>
          <ul class="flex flex-col gap-0.5">
            <For each={due()}>
              {(task) => (
                <li class="min-w-0 truncate">
                  <a href={taskPageHref(task)} class="hover:underline" dir="auto">
                    <span class="text-fg-subtle tabular-nums">{taskName(task)}</span> {task.title}
                  </a>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </Show>
    </section>
  )
}
