/**
 * Every write is a named command: decode the input, check permission, run in one transaction with
 * its audit entry and reference changes, then publish events after commit. Nothing else writes.
 *
 * Components take part in three places: a component acting may start only the commands on its
 * allowlist; a command with a before-hook runs the running components' handlers on its proposed
 * input (outermost command only, after a first permission check, before its transaction, never on
 * a replay), then decodes and authorizes the changed input again; and its events go to the durable
 * outbox inside its transaction.
 */
import { actorUserId, CurrentActor } from "@audit/domain/actor"
import { componentMayRun } from "@audit/domain/components/acting"
import { type Conflict, Forbidden, ValidationError } from "@audit/domain/errors"
import type { UserId } from "@audit/domain/ids"
import { createHash } from "node:crypto"
import { Context, Effect, Option, Schema } from "effect"
import { DurableOutbox } from "./components/hooks.ts"
import { RequestIdempotencyKey } from "./request.ts"
import { EventBus } from "./shared/event-bus.ts"
import { relayAccess } from "./realtime/access-signal.ts"
import type { Secrets } from "./shared/secrets.ts"
import { Transactions } from "./shared/transactions.ts"
import { CommandScope, TrailStore, writeTrail } from "./trail.ts"
import { indexedByEdits } from "./search/indexed-events.ts"

export interface CommandSpec<I, IE, O, OE, E, R, EA, RA, P = void, EP = never, RP = never> {
  readonly input: Schema.Codec<I, IE>
  readonly output: Schema.Codec<O, OE>
  /**
   * Permission check. Runs inside the transaction, so a revocation that committed before the write
   * is seen by it. A command with `prepare` is also checked once before `prepare`.
   */
  readonly authorize: (input: I) => Effect.Effect<void, EA, RA>
  /**
   * Work that needs no database, such as parsing a large input: runs after a first `authorize` and
   * before the transaction opens, so it holds no connection or lock. Its result is `run`'s second
   * argument.
   */
  readonly prepare?: (input: I) => Effect.Effect<P, EP, RP>
  /**
   * Undoes what `prepare` did outside the database (such as storing blobs) when the command then
   * fails or is interrupted before it commits.
   */
  readonly discard?: (prepared: P) => Effect.Effect<void, never, RP>
  /** The change itself; runs inside the transaction. */
  readonly run: (input: I, prepared: P) => Effect.Effect<O, E, R>
  /**
   * Its before-hook: asks the running components about the proposed input and returns it with
   * their answer applied (editable fields only). The result is decoded and authorized again.
   */
  readonly hook?: (input: I) => Effect.Effect<I, ValidationError, Exclude<R, CommandScope>>
  /**
   * `false` for a command whose output is a secret: an idempotency key is taken and ignored, so
   * the output is never stored and a retried call runs again.
   */
  readonly idempotent?: false
}

export interface ExecuteOptions {
  /**
   * Safe client retries: for 24 h, the same key from the same person returns the stored result of
   * the first call instead of running again. Without it, the request's `RequestIdempotencyKey` is
   * used. A key reused with a different command or input fails with `ValidationError`.
   */
  readonly idempotencyKey?: string
}

export interface Command<Name extends string, I, IE, O, E, R> {
  readonly name: Name
  readonly input: Schema.Codec<I, IE>
  readonly output: Schema.Codec<O, unknown>
  readonly execute: (input: I, options?: ExecuteOptions) => Effect.Effect<O, E | ValidationError, R>
  /** For untrusted callers (components): decodes first, failing with `ValidationError`. */
  readonly executeUnknown: (
    input: unknown,
    options?: ExecuteOptions,
  ) => Effect.Effect<O, E | ValidationError, R>
}

export interface IdempotencyClaim {
  readonly key: string
  readonly actorId: UserId
  readonly command: string
  /** SHA-256 of the command name and its JSON-encoded input. */
  readonly fingerprint: string
  readonly now: Date
  readonly expiresAt: Date
}

/** `Claimed`: the key is this transaction's. `Taken`: an unexpired earlier call holds it. */
export type ClaimOutcome =
  | { readonly _tag: "Claimed" }
  | {
      readonly _tag: "Taken"
      readonly fingerprint: string
      /** The earlier call's output, JSON-encoded. */
      readonly result: unknown
    }

export interface IdempotencyStoreShape {
  /**
   * Must run inside `Transactions.withTransaction`. Claims `key` for `actorId`, taking over a row
   * that expired before `now`. While another transaction holds the key, waits for it to finish.
   * Also deletes a batch of expired keys.
   */
  readonly claim: (claim: IdempotencyClaim) => Effect.Effect<ClaimOutcome>
  /** Stores the output of the command that claimed `key` in the current transaction. */
  readonly complete: (actorId: UserId, key: string, result: unknown) => Effect.Effect<void>
  /** Whether an unexpired call already holds `key` for `actorId`: the request is a replay. */
  readonly taken: (actorId: UserId, key: string, now: Date) => Effect.Effect<boolean>
}

export class IdempotencyStore extends Context.Service<IdempotencyStore, IdempotencyStoreShape>()(
  "@audit/application/IdempotencyStore",
) {}

const IDEMPOTENCY_HOURS = 24

export const make = <
  const Name extends string,
  I,
  IE,
  O,
  OE,
  E,
  R,
  EA,
  RA,
  P = void,
  EP = never,
  RP = never,
>(
  name: Name,
  spec: CommandSpec<I, IE, O, OE, E, R, EA, RA, P, EP, RP>,
): Command<
  Name,
  I,
  IE,
  O,
  E | EA | EP | ValidationError | Conflict | Forbidden,
  | Exclude<R, CommandScope>
  | RA
  | RP
  | CurrentActor
  | Transactions
  | IdempotencyStore
  | TrailStore
  | Secrets
  | EventBus
> => {
  const inputJson = Schema.toCodecJson(spec.input)
  const outputJson = Schema.toCodecJson(spec.output)

  type Requirements =
    | Exclude<R, CommandScope>
    | RA
    | RP
    | CurrentActor
    | Transactions
    | IdempotencyStore
    | TrailStore
    | Secrets
    | EventBus
  const execute = (
    input: I,
    options?: ExecuteOptions,
  ): Effect.Effect<O, E | EA | EP | ValidationError | Conflict | Forbidden, Requirements> =>
    Effect.gen(function* () {
      const actor = yield* CurrentActor
      const transactions = yield* Transactions
      const idempotency = yield* IdempotencyStore
      const bus = yield* EventBus
      const outbox = yield* DurableOutbox
      const parent = yield* Effect.serviceOption(CommandScope)
      // A component transaction is a scope, not a command: what runs in it is outermost.
      const outermost = Option.isNone(parent) || parent.value.outer === true

      // A component starts only what its allowlist names; what that command runs is its own.
      if (
        actor._tag === "component" &&
        outermost &&
        !componentMayRun(actor.onBehalfOf, actor.assistant, name)
      ) {
        return yield* new Forbidden({ action: name, message: `Components may not run ${name}` })
      }

      const userId = actorUserId(actor)
      const requested = options?.idempotencyKey ?? (yield* RequestIdempotencyKey).take()
      const key = spec.idempotent === false ? undefined : requested
      // The fingerprint is of what the caller sent, so a replay matches whatever hooks answered.
      const original = input
      const replay =
        key !== undefined && userId !== null && outermost && Option.isNone(parent)
          ? yield* idempotency.taken(userId, key, new Date())
          : false

      if (spec.hook !== undefined && outermost && !replay) {
        yield* spec.authorize(original)
        const answered = yield* spec.hook(original)
        // Decoded again: a hook's answer gets the checks the caller's input got.
        const encoded = yield* Schema.encodeEffect(spec.input)(answered).pipe(Effect.orDie)
        input = yield* Schema.decodeUnknownEffect(spec.input)(encoded).pipe(
          Effect.mapError((issue) => new ValidationError({ message: issue.message })),
        )
      }

      // Unauthorized callers never reach `prepare`; the check inside the transaction is the one
      // the write relies on.
      if (spec.prepare !== undefined) yield* spec.authorize(input)
      const prepared = spec.prepare === undefined ? (undefined as P) : yield* spec.prepare(input)

      // What `prepare` left outside the database (stored blobs, say) is undone if nothing commits.
      const discard = spec.discard
      const undoOnFailure = <A, E2, R2>(work: Effect.Effect<A, E2, R2>) =>
        discard === undefined ? work : work.pipe(Effect.onError(() => discard(prepared)))

      const scope = CommandScope.of({ name, events: [], trailEntries: 0 })
      const body = Effect.gen(function* () {
        // A transaction that collided is run again: start each attempt with no events or entries.
        scope.events.length = 0
        scope.trailEntries = 0
        // Not a plain assignment: TypeScript would narrow it and miss that `run` may set it.
        Object.assign(scope, { unchanged: false })
        const output = yield* spec.run(input, prepared)
        // Once per change: an enclosing command gathers its children's edits with its own.
        if (outermost) indexedByEdits(scope.events)
        if (scope.trailEntries === 0 && scope.unchanged !== true) {
          yield* writeTrail({ action: name })
        }
        return output
      }).pipe(Effect.provideService(CommandScope, scope))

      // Run by another command: its transaction is a savepoint of the enclosing one, so its events
      // wait for the enclosing command to commit, and the enclosing call owns idempotency.
      if (Option.isSome(parent)) {
        const output = yield* undoOnFailure(
          transactions.withTransaction(spec.authorize(input).pipe(Effect.andThen(body))),
        )
        parent.value.events.push(...scope.events)
        return output
      }

      // The work stays interruptible (an interrupted transaction rolls back), but once it has
      // committed, a caller going away (a client disconnect) can't drop the change's events.
      // Durable subscribers get the events from rows written in the same transaction.
      const commitThenPublish = <A, E2, R2>(
        work: Effect.Effect<A, E2, R2>,
        published: (result: A) => boolean,
      ) =>
        Effect.uninterruptibleMask((restore) =>
          undoOnFailure(
            transactions.withTransaction(
              restore(work).pipe(Effect.tap(() => outbox.write(scope.events))),
            ),
          ).pipe(
            Effect.tap((result) =>
              published(result)
                ? Effect.andThen(bus.publish(scope.events), relayAccess(scope.events))
                : Effect.void,
            ),
          ),
        )

      if (key === undefined || userId === null) {
        return yield* commitThenPublish(
          spec.authorize(input).pipe(Effect.andThen(body)),
          () => true,
        )
      }

      const encodedInput = yield* Schema.encodeEffect(inputJson)(original).pipe(Effect.orDie)
      const fingerprint = createHash("sha256")
        .update(`${name}\n${JSON.stringify(encodedInput)}`)
        .digest("hex")
      // The claim is the transaction's first write: a concurrent call with the same key waits on
      // it, then sees the committed result, and a rollback releases the key for a retry.
      const outcome = yield* commitThenPublish(
        Effect.gen(function* () {
          yield* spec.authorize(input)
          const now = new Date()
          const claim = yield* idempotency.claim({
            key,
            actorId: userId,
            command: name,
            fingerprint,
            now,
            expiresAt: new Date(now.getTime() + IDEMPOTENCY_HOURS * 3_600_000),
          })
          if (claim._tag === "Taken") {
            if (claim.fingerprint !== fingerprint) {
              return yield* new ValidationError({
                message: "The Idempotency-Key was already used for a different request",
                field: "idempotencyKey",
              })
            }
            const stored = yield* Schema.decodeUnknownEffect(outputJson)(claim.result).pipe(
              Effect.orDie,
            )
            return { replayed: true, output: stored } as const
          }
          const output = yield* body
          const encoded = yield* Schema.encodeEffect(outputJson)(output).pipe(Effect.orDie)
          yield* idempotency.complete(userId, key, encoded)
          return { replayed: false, output } as const
        }),
        (result) => !result.replayed,
      )
      return outcome.output
    }).pipe(Effect.withSpan(`command ${name}`))

  return {
    name,
    input: spec.input,
    output: spec.output as Schema.Codec<O, unknown>,
    execute,
    executeUnknown: (input, options) =>
      Schema.decodeUnknownEffect(spec.input)(input).pipe(
        Effect.mapError((issue) => new ValidationError({ message: issue.message })),
        Effect.flatMap((decoded) => execute(decoded, options)),
      ),
  }
}
