/**
 * `InstanceSignals` over Postgres `LISTEN`/`NOTIFY` on one channel: every instance on the database
 * hears every notice, its own included. The listener holds one connection for the life of the
 * layer; a notice that cannot be read is logged and dropped.
 */
import { InstanceSignals } from "@audit/application/shared/signals"
import * as PgClient from "@effect/sql-pg/PgClient"
import { Effect, Layer, Queue } from "effect"

const CHANNEL = "audit_signals"
/** `NOTIFY` refuses payloads of 8000 bytes or more. */
const MAX_PAYLOAD = 7_000

export const instanceSignalsLayer = Layer.effect(
  InstanceSignals,
  Effect.gen(function* () {
    const client = yield* PgClient.PgClient
    const handlers = new Map<string, Set<(data: unknown) => Effect.Effect<void>>>()
    const notices = yield* client.listen(CHANNEL).pipe(Effect.orDie)
    const dispatch = (payload: string) =>
      Effect.gen(function* () {
        const { topic, data } = JSON.parse(payload) as {
          readonly topic: string
          readonly data: unknown
        }
        for (const handler of handlers.get(topic) ?? []) yield* handler(data)
      }).pipe(Effect.catchCause((cause) => Effect.logWarning("an instance signal failed", cause)))
    // Ends only when the listening connection is lost; caches then age out on their own.
    yield* Effect.forkScoped(
      Effect.forever(
        Effect.flatMap(Queue.take(notices), (notice) => dispatch(notice.payload)),
      ).pipe(Effect.catchCause((cause) => Effect.logError("instance signals stopped", cause))),
    )
    return InstanceSignals.of({
      publish: (topic, data) =>
        Effect.gen(function* () {
          const payload = JSON.stringify({ topic, data })
          if (Buffer.byteLength(payload) > MAX_PAYLOAD) {
            return yield* Effect.die(new Error(`signal ${topic} is over ${MAX_PAYLOAD} bytes`))
          }
          yield* client.notify(CHANNEL, payload).pipe(Effect.orDie)
        }),
      subscribe: (topic, handler) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            const set = handlers.get(topic) ?? new Set()
            set.add(handler)
            handlers.set(topic, set)
          }),
          () => Effect.sync(() => handlers.get(topic)?.delete(handler)),
        ),
    })
  }),
)
