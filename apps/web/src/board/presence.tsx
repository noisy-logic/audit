/**
 * Who else has the project's board or list open, and which task: faces in the top bar, and in the
 * task's panel the people looking at the same task. Loaded after the page, which shows nothing of
 * it until someone else is there.
 */
import type { EntityId } from "@audit/domain/ids"
import { AvatarGroup } from "@audit/kit/avatar"
import { joinPresence, presenceOf, setPresenceFocus } from "@audit/web-core/realtime/connection"
import { sessionQuery } from "@audit/web-core/queries"
import { plural, t } from "@lingui/core/macro"
import { useQuery } from "@tanstack/solid-query"
import { createEffect, createMemo, onCleanup, Show } from "solid-js"
import { fromStore } from "../lib/reactive.ts"

const others = (scope: string) => {
  const session = useQuery(() => ({ ...sessionQuery, enabled: false }))
  const viewers = fromStore(presenceOf(scope))
  return createMemo(() => viewers().filter((viewer) => viewer.userId !== session.data?.userId))
}

const Faces = (props: { people: ReadonlyArray<{ name: string }>; label: string }) => (
  <Show when={props.people.length > 0}>
    <div role="img" aria-label={props.label} title={props.label} class="flex items-center">
      <AvatarGroup people={props.people} size="sm" max={3} decorative />
    </div>
  </Show>
)

const names = (people: ReadonlyArray<{ name: string }>) =>
  people.length === 1
    ? t`${people[0]?.name ?? ""} is here too`
    : plural(people.length, {
        one: "# other person is here",
        other: "# other people are here",
      })

/** Joins the project's presence while the page shows; the faces of the others on it. */
export const PageViewers = (props: { projectId: string; taskId: string | undefined }) => {
  const scope = `project:${props.projectId}`
  onCleanup(joinPresence(scope))
  // The open task is where this person is: the others' panels show them on it.
  createEffect(() => setPresenceFocus(scope, (props.taskId ?? null) as EntityId | null))
  const people = others(scope)
  return <Faces people={people()} label={names(people())} />
}

/** The others with the same task open, in its panel. */
export const TaskViewers = (props: { projectId: string; taskId: string }) => {
  const viewers = others(`project:${props.projectId}`)
  const people = () => viewers().filter((viewer) => viewer.focusEntityId === props.taskId)
  return (
    <Faces
      people={people()}
      label={
        people().length === 1
          ? t`${people()[0]?.name ?? ""} is also viewing this task`
          : plural(people().length, {
              one: "# other person is viewing this task",
              other: "# other people are viewing this task",
            })
      }
    />
  )
}
