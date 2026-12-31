import type { Member } from "@audit/domain/identity/schema"
import type { ActivityChange, ActivityEntry, Priority } from "@audit/domain/tasks/schema"
import { Button } from "@audit/kit/button"
import { priorityNames } from "@audit/web-core/tasks/labels"
import { formatDateTime, formatDay } from "@audit/web-core/time"
import { plural, t } from "@lingui/core/macro"
import ChevronDown from "lucide-solid/icons/chevron-down"
import ChevronRight from "lucide-solid/icons/chevron-right"
import { createSignal, createUniqueId, For, Show } from "solid-js"

const actionLabel = (action: string): string => {
  switch (action) {
    case "task.created":
      return t`created the task`
    case "task.updated":
      return t`updated the task`
    case "task.moved":
      return t`moved the task`
    case "task.deleted":
      return t`deleted the task`
    case "task.restored":
      return t`restored the task`
    case "comment.created":
      return t`commented`
    case "comment.updated":
      return t`edited a comment`
    case "comment.deleted":
      return t`deleted a comment`
    default:
      return action
  }
}

/** A calendar day as stored (`2026-12-28T00:00:00.000Z`), in the reader's words. */
const day = (value: string) =>
  formatDay(value.slice(0, 10), { day: "numeric", month: "short", year: "numeric" })

const list = (names: ReadonlyArray<string>) => names.join(", ")

/** Fields read as one value before and one after; a date as the day it shows. */
const SCALAR: Partial<Record<ActivityChange["field"], (value: string) => string>> = {
  status: String,
  title: String,
  priority: String,
  parent: String,
  estimate: String,
  dueAt: day,
  startAt: day,
}

/**
 * One change in words, after the person who made it: "moved it from To do to Done". One that
 * reads the same before and after (a card moved inside its column, a date saved again) says
 * nothing: none.
 */
const changeText = (change: ActivityChange): ReadonlyArray<string> => {
  const from = change.from ?? null
  const to = change.to ?? null
  const read = SCALAR[change.field]
  if (
    read !== undefined &&
    change.hidden !== true &&
    (from === null ? null : read(from)) === (to === null ? null : read(to))
  )
    return []
  switch (change.field) {
    case "status":
      return from !== null && to !== null
        ? [t`moved it from ${from} to ${to}`]
        : to !== null
          ? [t`moved it to ${to}`]
          : [t`moved the task`]
    case "title":
      return [t`renamed it from “${from ?? ""}” to “${to ?? ""}”`]
    case "priority": {
      const names = priorityNames()
      const name = (value: string | null) => names[(value ?? "none") as Priority] ?? value ?? ""
      return [t`changed the priority from ${name(from)} to ${name(to)}`]
    }
    case "parent":
      return change.hidden === true
        ? [t`changed the parent task`]
        : to === null
          ? [t`took it out of ${from ?? ""}`]
          : [t`made it a subtask of ${to}`]
    case "dueAt":
      return to === null
        ? [t`removed the due date`]
        : from === null
          ? [t`set the due date to ${day(to)}`]
          : [t`moved the due date from ${day(from)} to ${day(to)}`]
    case "startAt":
      return to === null
        ? [t`removed the start date`]
        : from === null
          ? [t`set the start date to ${day(to)}`]
          : [t`moved the start date from ${day(from)} to ${day(to)}`]
    case "estimate":
      return to === null ? [t`removed the estimate`] : [t`set the estimate to ${to}`]
    case "description":
      return [t`edited the description`]
    case "assignees":
    case "labels":
    case "tags": {
      const added = change.added ?? []
      const removed = change.removed ?? []
      const say = {
        assignees: {
          added: (names: string) => t`assigned ${names}`,
          removed: (names: string) => t`unassigned ${names}`,
        },
        labels: {
          added: (names: string, count: number) =>
            plural(count, { one: `added the label ${names}`, other: `added the labels ${names}` }),
          removed: (names: string, count: number) =>
            plural(count, {
              one: `removed the label ${names}`,
              other: `removed the labels ${names}`,
            }),
        },
        tags: {
          added: (names: string) => t`added ${names}`,
          removed: (names: string) => t`removed ${names}`,
        },
      }[change.field]
      const shown = (names: ReadonlyArray<string>) =>
        change.field === "tags" ? list(names.map((tag) => `#${tag}`)) : list(names)
      return [
        ...(added.length > 0 ? [say.added(shown(added), added.length)] : []),
        ...(removed.length > 0 ? [say.removed(shown(removed), removed.length)] : []),
      ]
    }
  }
}

/**
 * What an entry did: its changes in words, else what kind of entry it is. `undefined` when it had
 * changes and none of them changed anything a reader sees: it is left out.
 */
export const entryText = (entry: ActivityEntry): string | undefined => {
  const parts = (entry.changes ?? []).flatMap(changeText)
  if (parts.length > 0) return parts.join("; ")
  return (entry.changes?.length ?? 0) > 0 ? undefined : actionLabel(entry.action)
}

/**
 * What happened to the task, newest first, under the comments and folded: it is looked up rarely.
 * Each entry says what changed, from what to what, by name; a component's change says why, as the
 * server lets the reader see it.
 */
const TaskActivity = (props: {
  entries: ReadonlyArray<ActivityEntry>
  members: ReadonlyArray<Member>
}) => {
  const [open, setOpen] = createSignal(false)
  const listId = createUniqueId()
  const newestFirst = () =>
    props.entries
      .flatMap((entry) => {
        const text = entryText(entry)
        return text === undefined ? [] : [{ entry, text }]
      })
      .sort((a, b) => b.entry.createdAt.getTime() - a.entry.createdAt.getTime())
  const actor = (entry: ActivityEntry) =>
    entry.actorId === null
      ? undefined
      : props.members.find((member) => member.userId === entry.actorId)?.displayName
  return (
    <Show when={newestFirst().length > 0}>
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
              {({ entry, text }) => (
                <li class="flex flex-wrap gap-x-2">
                  <Show when={actor(entry)}>
                    {(name) => (
                      <span class="font-medium text-fg-strong" dir="auto">
                        {name()}
                      </span>
                    )}
                  </Show>
                  <span dir="auto">{text}</span>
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
