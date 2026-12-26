import { Context, Schema } from "effect"
import { UserId } from "./ids.ts"
import { WorkspaceRole } from "./roles.ts"

/** A signed-in person acting for themselves. */
export const UserActor = Schema.TaggedStruct("user", {
  userId: UserId,
  role: WorkspaceRole,
})
export type UserActor = typeof UserActor.Type

/**
 * A component acting: for a person (`onBehalfOf`, with that person's rights, limited to the
 * actions components may take) or as itself (`null`, only on its own item types). `assistant`
 * marks it as the assistant writing for that person (`person.assistant()`), recorded as the
 * assistant's, not the person's.
 */
export const ComponentActor = Schema.TaggedStruct("component", {
  componentId: Schema.String,
  onBehalfOf: Schema.NullOr(UserId),
  role: Schema.NullOr(WorkspaceRole),
  assistant: Schema.Boolean,
})
export type ComponentActor = typeof ComponentActor.Type

/** The server itself: jobs, setup, migrations. */
export const SystemActor = Schema.TaggedStruct("system", {
  reason: Schema.String,
})
export type SystemActor = typeof SystemActor.Type

export const Actor = Schema.Union([UserActor, ComponentActor, SystemActor])
export type Actor = typeof Actor.Type

/** Who is acting in the current request, job or component call. */
export class CurrentActor extends Context.Service<CurrentActor, Actor>()(
  "@audit/domain/CurrentActor",
) {}

/**
 * The assistant writing for a person, for the mark on what it writes: a component's id when a
 * component acts as the assistant; `null` for anyone else.
 */
export const assistedBy = (actor: Actor): string | null =>
  actor._tag === "component" && actor.assistant ? actor.componentId : null

/** The user whose permissions apply, or `null` for the system. */
export const actorUserId = (actor: Actor): UserId | null => {
  switch (actor._tag) {
    case "user":
      return actor.userId
    case "component":
      return actor.onBehalfOf
    case "system":
      return null
  }
}
