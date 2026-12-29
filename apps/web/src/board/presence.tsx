/**
 * Who else has the project's board or list open: faces in the top bar; and in the task's panel the
 * people who have the same task open. Loaded after the page, which shows nothing of it until
 * someone else is there.
 */
import type { EntityId } from "@audit/domain/ids"
import { AvatarGroup } from "@audit/kit/avatar"
import { joinPresence, presenceOf, setPresenceFocus } from "@audit/web-core/realtime/connection"
import { sessionQuery } from "@audit/web-core/queries"
import { plural, t } from "@lingui/core/macro"
import { useQuery } from "@tanstack/solid-query"
import { createMemo, onCleanup, Show } from "solid-js"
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
export const PageViewers = (props: { projectId: string }) => {
  const scope = `project:${props.projectId}`
  onCleanup(joinPresence(scope))
  const people = others(scope)
  return <Faces people={people()} label={names(people())} />
}

/**
 * Joins the task's own presence while its panel shows it, focused on the task: the server names
 * a focus only inside the scope of the entity it is, so only those who may read the task see who
 * has it open.
 */
export const TaskViewers = (props: { taskId: string }) => {
  const scope = `entity:${props.taskId}`
  onCleanup(joinPresence(scope))
  setPresenceFocus(scope, props.taskId as EntityId)
  const people = others(scope)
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
