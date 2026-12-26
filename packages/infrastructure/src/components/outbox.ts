/**
 * The durable event outbox. A command's events are queued, in its own transaction, as one job per
 * (event, component with a durable subscription to it): the job table is the outbox, so an event
 * exists for its subscribers exactly when the change that made it commits, and a crash between the
 * commit and the delivery loses nothing. Delivery is at least once, each event carrying its id,
 * and waits while the subscriber is stopped. Subscriptions are read from the manifests of the
 * components wanted running, so it works on every instance and in the CLI, whatever runs there.
 */
import { componentJob } from "@audit/application/components/host"
import { DurableOutbox } from "@audit/application/components/hooks"
import { sha256Hex } from "@audit/application/components/package"
import { Jobs } from "@audit/application/shared/jobs"
import type { DomainEvent } from "@audit/domain/events"
import { sql } from "drizzle-orm"
import { Effect, Layer } from "effect"
import { randomUUID } from "node:crypto"
import { Db } from "../database.ts"

/** The job name a durable delivery runs under; not a name a component can declare. */
export const EVENT_JOB = "@event"

/** The type subscribers know an event by: its tag, or `<component>:<name>` for a component's. */
export const eventType = (event: DomainEvent): string =>
  event._tag === "ComponentEmitted" ? `${event.componentId}:${event.name}` : event._tag

/** A UUID derived from `text`: the same delivery queued twice is one job. */
export const derivedId = (text: string) => {
  const hex = sha256Hex(text)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

export const durableOutboxLayer = Layer.effect(
  DurableOutbox,
  Effect.gen(function* () {
    const db = yield* Db
    const jobs = yield* Jobs
    return {
      write: (events) =>
        Effect.gen(function* () {
          if (events.length === 0) return
          const types = [...new Set(events.map(eventType))]
          const subscriptions = (yield* db
            .execute(
              sql`
                select c.id as component, s->>'type' as type
                from components c,
                  jsonb_array_elements(coalesce(c.manifest->'contributes'->'events'->'subscribe', '[]'::jsonb)) s
                where c.status in ('enabled', 'failed', 'blocked')
                  and (s->>'durable')::boolean is true
                  and s->>'type' = any(${sql.param(types)}::text[])`,
            )
            .pipe(Effect.orDie)).rows as unknown as ReadonlyArray<{
            component: string
            type: string
          }>
          if (subscriptions.length === 0) return
          for (const event of events) {
            const type = eventType(event)
            const eventId = randomUUID()
            for (const { component } of subscriptions.filter((row) => row.type === type)) {
              yield* jobs.enqueue(
                componentJob,
                {
                  component,
                  job: EVENT_JOB,
                  data: { id: eventId, type, event: JSON.parse(JSON.stringify(event)) },
                },
                { group: component, id: derivedId(`${eventId}:${component}`) },
              )
            }
          }
        }),
    }
  }),
)
