/**
 * `InstanceSignals` over Postgres `LISTEN`/`NOTIFY` on one channel: every instance on the database
 * hears every notice, its own included. The listener holds one connection; when it is lost the
 * listener connects again (once a second) and, since notices sent meanwhile are gone, hands every
 * `SIGNALS_RECONNECTED` handler a notice so it can act as if anything had changed. A notice that
 * cannot be read is logged and dropped.
 */
import { InstanceSignals, SIGNALS_RECONNECTED } from "@audit/application/shared/signals"
import * as PgClient from "@effect/sql-pg/PgClient"
import { Deferred, Effect, Layer, Queue } from "effect"

const CHANNEL = "audit_signals"
/** `NOTIFY` refuses payloads of 8000 bytes or more. */
const MAX_PAYLOAD = 7_000
const RECONNECT_EVERY = "1 second"

export const instanceSignalsLayer = Layer.effect(
  InstanceSignals,
  Effect.gen(function* () {
    const client = yield* PgClient.PgClient
    const instance = Bun.randomUUIDv7()
    const handlers = new Map<
      string,
      Set<(data: unknown, origin: "self" | "other") => Effect.Effect<void>>
    >()
    const run = (topic: string, data: unknown, origin: "self" | "other") =>
      Effect.gen(function* () {
        for (const handler of handlers.get(topic) ?? []) yield* handler(data, origin)
      })
    const dispatch = (payload: string) =>
      Effect.gen(function* () {
        const { topic, data, from } = JSON.parse(payload) as {
          readonly topic: string
          readonly data: unknown
          readonly from?: string
        }
        yield* run(topic, data, from === instance ? "self" : "other")
      }).pipe(Effect.catchCause((cause) => Effect.logWarning("an instance signal failed", cause)))

    const listening = yield* Deferred.make<void>()
    let connections = 0
    /** One listening connection, until it is lost. */
    const listen = Effect.scoped(
      Effect.gen(function* () {
        const notices = yield* client.listen(CHANNEL)
        connections++
        yield* Deferred.succeed(listening, undefined)
        if (connections > 1) {
          yield* Effect.logWarning("instance signals reconnected; notices may have been lost")
          yield* run(SIGNALS_RECONNECTED, null, "self")
        }
        return yield* Effect.forever(
          Effect.flatMap(Queue.take(notices), (notice) => dispatch(notice.payload)),
        )
      }),
    )
    yield* Effect.forkScoped(
      Effect.forever(
        listen.pipe(
          Effect.catchCause((cause) => Effect.logError("instance signals lost", cause)),
          Effect.andThen(Effect.sleep(RECONNECT_EVERY)),
        ),
      ),
    )
    yield* Deferred.await(listening)

    return InstanceSignals.of({
      publish: (topic, data) =>
        Effect.gen(function* () {
          const payload = JSON.stringify({ topic, data, from: instance })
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
