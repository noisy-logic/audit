import { Context, type Effect, type Scope } from "effect"

/**
 * Small notices between the server instances sharing one database, such as "drop these cached
 * cards" or "this component's settings changed". Every instance, the sender included, gets each
 * notice; a notice is a hint to drop or reload, never data to keep, so one missed while an
 * instance was starting costs nothing but a stale cache until it expires.
 */
export interface InstanceSignalsShape {
  /** Sends `data` (JSON, under 7 KB) to every instance's `topic` handlers. */
  readonly publish: (topic: string, data: unknown) => Effect.Effect<void>
  /** Calls `handler` for each notice of `topic` while the scope lasts. */
  readonly subscribe: (
    topic: string,
    handler: (data: unknown) => Effect.Effect<void>,
  ) => Effect.Effect<void, never, Scope.Scope>
}

export class InstanceSignals extends Context.Service<InstanceSignals, InstanceSignalsShape>()(
  "@audit/application/InstanceSignals",
) {}
