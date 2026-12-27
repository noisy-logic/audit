/**
 * The seams through which running components take part in core's commands: before-hooks and value
 * transformers (`ComponentHooks`), and the durable event outbox (`DurableOutbox`). Both default to
 * doing nothing, so core runs the same without the component runtime (tests, the CLI, safe mode);
 * the runtime provides the real ones.
 */
import type {
  BeforeHookName,
  BeforeHookPayloads,
  TransformerName,
  TransformerValues,
} from "@audit/domain/components/hooks"
import type { ValidationError } from "@audit/domain/errors"
import { actorUserId, CurrentActor } from "@audit/domain/actor"
import type { DomainEvent } from "@audit/domain/events"
import type { UserId } from "@audit/domain/ids"
import { Context, Effect } from "effect"

export interface HookCall {
  /** The person making the change; `null` for the server itself. */
  readonly userId: UserId | null
}

export interface ComponentHooksShape {
  /**
   * Runs every running component's handlers for `name` in order, each on the previous answer.
   * Fails with `ValidationError` when one refuses (or, for a fail-closed hook, breaks).
   */
  readonly before: <K extends BeforeHookName>(
    name: K,
    input: BeforeHookPayloads[K]["input"],
    call: HookCall,
  ) => Effect.Effect<BeforeHookPayloads[K]["result"], ValidationError>
  /** Passes `value` through every running transformer for `name`; a broken one is skipped. */
  readonly transform: <K extends TransformerName>(
    name: K,
    value: TransformerValues[K],
    call: HookCall,
  ) => Effect.Effect<TransformerValues[K]>
}

/** What hooks would answer with no component running: the input's editable fields unchanged. */
const unchanged: ComponentHooksShape = {
  before: (_name, input) => Effect.succeed(input as never),
  transform: (_name, value) => Effect.succeed(value),
}

export const ComponentHooks = Context.Reference<ComponentHooksShape>(
  "@audit/application/ComponentHooks",
  { defaultValue: () => unchanged },
)

export interface DurableOutboxShape {
  /**
   * Must run inside the transaction that made `events`: queues each one for every component with a
   * durable subscription to it, so they are delivered, at least once, exactly when it commits.
   */
  readonly write: (events: ReadonlyArray<DomainEvent>) => Effect.Effect<void>
}

export const DurableOutbox = Context.Reference<DurableOutboxShape>(
  "@audit/application/DurableOutbox",
  { defaultValue: () => ({ write: () => Effect.void }) },
)

export interface ComponentRankersShape {
  /**
   * Each running ranker's ranking of core items for a query, ids best first, each cut off when
   * slow. Core keeps only what the person may read and fuses them with its own ranking.
   */
  readonly rank: (input: {
    readonly userId: UserId
    readonly text: string
    readonly limit: number
  }) => Effect.Effect<ReadonlyArray<ReadonlyArray<string>>>
}

export const ComponentRankers = Context.Reference<ComponentRankersShape>(
  "@audit/application/ComponentRankers",
  { defaultValue: () => ({ rank: () => Effect.succeed([]) }) },
)

/** Asks the running components' `name` hooks about a proposed change, as the current actor. */
export const askBefore = <K extends BeforeHookName>(
  name: K,
  input: BeforeHookPayloads[K]["input"],
) =>
  Effect.gen(function* () {
    const hooks = yield* ComponentHooks
    return yield* hooks.before(name, input, { userId: actorUserId(yield* CurrentActor) })
  })
