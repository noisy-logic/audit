import type { Member } from "@audit/domain/identity/schema"
import type { ActivityEntry } from "@audit/domain/tasks/schema"
import { Button } from "@audit/kit/button"
import { formatDateTime } from "@audit/web-core/time"
import { t } from "@lingui/core/macro"
import ChevronDown from "lucide-solid/icons/chevron-down"
import ChevronRight from "lucide-solid/icons/chevron-right"
import { createSignal, createUniqueId, For, Show } from "solid-js"

const actionLabel = (action: string): string => {
  switch (action) {
    case "task.created":
      return t`Created the task`
    case "task.updated":
      return t`Updated the task`
    case "task.moved":
      return t`Moved the task`
    case "task.deleted":
      return t`Deleted the task`
    case "task.restored":
      return t`Restored the task`
    case "comment.created":
      return t`Commented`
    case "comment.updated":
      return t`Edited a comment`
    case "comment.deleted":
      return t`Deleted a comment`
    default:
      return action
  }
}

/**
 * What happened to the task, newest first, under the comments and folded: it is looked up rarely.
 * A component's change says why, as the server lets the reader see it.
 */
const TaskActivity = (props: {
  entries: ReadonlyArray<ActivityEntry>
  members: ReadonlyArray<Member>
}) => {
  const [open, setOpen] = createSignal(false)
  const listId = createUniqueId()
  const newestFirst = () =>
    [...props.entries].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
  const actor = (entry: ActivityEntry) =>
    entry.actorId === null
      ? undefined
      : props.members.find((member) => member.userId === entry.actorId)?.displayName
  return (
    <Show when={props.entries.length > 0}>
      <section class="flex flex-col gap-2">
        <Button
          variant="ghost"
          size="sm"
          class="-ms-2 self-start text-fg-subtle"
          icon={open() ? ChevronDown : ChevronRight}
          aria-expanded={open()}
          aria-controls={listId}
          onClick={() => setOpen(!open())}
        >
          {t`Activity`}
        </Button>
        <Show when={open()}>
          <ol id={listId} class="flex flex-col gap-1.5 text-sm">
            <For each={newestFirst()}>
              {(entry) => (
                <li class="flex flex-wrap gap-x-2">
                  <Show when={actor(entry)}>
                    {(name) => (
                      <span class="font-medium text-fg-strong" dir="auto">
                        {name()}
                      </span>
                    )}
                  </Show>
                  <span>{actionLabel(entry.action)}</span>
                  <Show when={entry.reason}>
                    {(reason) => (
                      <span class="text-fg-subtle" dir="auto">
                        {reason()}
                      </span>
                    )}
                  </Show>
                  <time class="text-fg-subtle" dateTime={entry.createdAt.toISOString()}>
                    {formatDateTime(entry.createdAt)}
                  </time>
                </li>
              )}
            </For>
          </ol>
        </Show>
      </section>
    </Show>
  )
}

export default TaskActivity
