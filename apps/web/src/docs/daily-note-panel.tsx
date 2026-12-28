/** On a daily note, under its title: the person's tasks due that day, as in v2.1.0. */
import { taskName, taskPageHref } from "@audit/web-core/entity-links"
import { sessionQuery } from "@audit/web-core/queries"
import { myTasksFilterOf, myTasksViewQuery } from "@audit/web-core/tasks/mine"
import { dueDay } from "@audit/web-core/time"
import { t } from "@lingui/core/macro"
import { useQuery } from "@tanstack/solid-query"
import { createMemo, For, Show } from "solid-js"

export const DailyNotePanel = (props: { date: string }) => {
  const session = useQuery(() => sessionQuery)
  const me = () => session.data?.userId
  // The reader's own: a project's shared note is read by many, each seeing their own tasks.
  const tasks = useQuery(() => ({
    ...myTasksViewQuery(myTasksFilterOf({}, me())),
    enabled: me() !== undefined,
  }))
  // Not read while pending: that would take the whole note off the screen until they are in.
  const due = createMemo(() =>
    ((tasks.isPending ? undefined : tasks.data)?.categories ?? [])
      .flatMap((category) => category.tasks)
      // A due date is a day, the same for everyone: no time zone moves it.
      .filter((task) => task.dueAt !== null && dueDay(task.dueAt) === props.date),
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
