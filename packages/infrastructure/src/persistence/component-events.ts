/**
 * Durable events (`component_events`): each subscriber's copy of an event is a row written in the
 * transaction of the change that made it (`DurableOutbox`), so an event exists for its
 * subscribers exactly when the change commits and a crash loses none. The runtime hands the rows
 * out (`deliveries`); the owner sees and retries what failed (`ComponentEvents`).
 *
 * Subscriptions are read from the manifests of the components wanted running or disabled, so a
 * component that is stopped, blocked or being updated still gets every event, and it works on
 * every instance and in the CLI, whatever runs there.
 */
import { DurableOutbox } from "@audit/application/components/hooks"
import { ComponentEvents } from "@audit/application/components/ports"
import { componentEvents } from "@audit/db/schema"
import type { DomainEvent } from "@audit/domain/events"
import { sql } from "drizzle-orm"
import { Effect, Layer } from "effect"
import type { SqlClient } from "effect/sql"
import { randomUUID } from "node:crypto"
import { Db } from "../database.ts"

/** The type subscribers know an event by: its tag, or `<component>:<name>` for a component's. */
export const eventType = (event: DomainEvent): string =>
  event._tag === "ComponentEmitted" ? `${event.componentId}:${event.name}` : event._tag

/** Components a durable subscriber may be in: all but uninstalled ones. */
const SUBSCRIBED = sql`c.status in ('enabled', 'failed', 'blocked', 'disabled')`

/**
 * Orders queueing against a subscription starting with its catch-up. Under READ COMMITTED each
 * would miss the other's uncommitted rows: a change queued for the subscribers it can see, and a
 * catch-up of the projects it can see. Every change that queues holds this lock shared from its
 * read of the subscriptions to its commit; a catch-up takes it alone, so it runs before such a
 * change reads (which then sees the subscription) or after it commits (and sees its project).
 */
const SUBSCRIPTIONS_LOCK = sql`hashtext('component_events.subscriptions')`

export const ComponentEventsLive = Layer.mergeAll(
  Layer.effect(
    DurableOutbox,
    Effect.gen(function* () {
      const db = yield* Db
      return {
        write: (events) =>
          Effect.gen(function* () {
            if (events.length === 0) return
            const types = [...new Set(events.map(eventType))]
            yield* db.execute(sql`select pg_advisory_xact_lock_shared(${SUBSCRIPTIONS_LOCK})`)
            const subscriptions = (yield* db.execute<{ component: string; type: string }>(sql`
              select c.id as component, s->>'type' as type
              from components c,
                jsonb_array_elements(coalesce(c.manifest->'contributes'->'events'->'subscribe', '[]'::jsonb)) s
              where ${SUBSCRIBED}
                and (s->>'durable')::boolean is true
                and s->>'type' = any(${sql.param(types)}::text[])`)).rows
            if (subscriptions.length === 0) return
            const rows = events.flatMap((event) => {
              const type = eventType(event)
              const eventId = randomUUID()
              // Plain JSON: what the subscriber reads back is what it would have got in memory.
              const stored = JSON.parse(JSON.stringify(event)) as Record<string, unknown>
              return subscriptions
                .filter((row) => row.type === type)
                .map((row) => ({
                  eventId,
                  componentId: row.component,
                  type,
                  itemId: event.entityId,
                  event: stored,
                }))
            })
            if (rows.length > 0) yield* db.insert(componentEvents).values(rows)
          }).pipe(Effect.orDie),
      }
    }),
  ),
  Layer.effect(
    ComponentEvents,
    Effect.gen(function* () {
      const db = yield* Db
      return ComponentEvents.of({
        catchUp: (componentId, types) =>
          types.includes("ProjectChanged")
            ? db.execute(sql`select pg_advisory_xact_lock(${SUBSCRIPTIONS_LOCK})`).pipe(
                Effect.andThen(
                  db.execute(sql`
                    insert into component_events (event_id, component_id, type, item_id, event)
                    select uuidv7(), ${componentId}, 'ProjectChanged', p.id, jsonb_build_object(
                      '_tag', 'ProjectChanged', 'kind', 'created',
                      'visibility', p.visibility, 'entityId', p.id, 'projectId', p.id,
                      'actorId', null, 'version', e.version)
                    from projects p join entities e on e.id = p.id
                    where e.deleted_at is null
                    order by e.created_at, p.id`),
                ),
                Effect.asVoid,
                Effect.orDie,
              )
            : Effect.void,
        backlog: (componentId) =>
          Effect.gen(function* () {
            // One read: an event that fails between two would be counted as waiting too.
            const [read] = (yield* db.execute<{
              waiting: number
              failed: ReadonlyArray<{
                event_id: string
                type: string
                item_id: string | null
                attempts: number
                last_error: string | null
                failed_at: string
                created_at: string
              }>
            }>(sql`
              select
                (select count(*)::int from component_events
                 where component_id = ${componentId} and failed_at is null) as waiting,
                (select coalesce(json_agg(event), '[]') from (
                   select event_id, type, item_id, attempts, last_error, failed_at, created_at
                   from component_events
                   where component_id = ${componentId} and failed_at is not null
                   order by seq limit 100) event) as failed`)).rows
            return {
              waiting: read?.waiting ?? 0,
              failed: (read?.failed ?? []).map((row) => ({
                eventId: row.event_id,
                type: row.type,
                itemId: row.item_id,
                attempts: row.attempts,
                error: row.last_error,
                failedAt: new Date(row.failed_at),
                createdAt: new Date(row.created_at),
              })),
            }
          }).pipe(Effect.orDie),
        retry: (componentId, eventId) =>
          db
            .execute<{ seq: string }>(
              sql`
                update component_events
                set failed_at = null, attempts = 0, next_at = now()
                where component_id = ${componentId} and failed_at is not null
                  ${eventId === null ? sql`` : sql`and event_id = ${eventId}::uuid`}
                returning seq`,
            )
            .pipe(
              Effect.map((result) => result.rows.length),
              Effect.orDie,
            ),
        drop: (componentId) =>
          db
            .execute(sql`delete from component_events where component_id = ${componentId}`)
            .pipe(Effect.asVoid, Effect.orDie),
      })
    }),
  ),
)

/** One event handed to a component under a lease. */
export interface Delivery {
  readonly seq: string
  readonly eventId: string
  readonly type: string
  readonly event: DomainEvent
  /** This one included. */
  readonly attempts: number
}

/** How deliveries are leased and retried. */
export interface DeliveryPolicy {
  /** A lease not renewed for this long is taken to belong to a dead instance. */
  readonly leaseMs: number
  /** The wait after the first failed attempt; it doubles after each one, up to `retryMaxMs`. */
  readonly retryMs: number
  readonly retryMaxMs: number
  /** After this many attempts the event fails for good, until the owner retries it. */
  readonly attempts: number
}

/**
 * The delivery side, for the runtime. Every write after the claim names the lease's token: a
 * delivery whose lease ran out and was taken over changes nothing of the new one.
 */
export const deliveries = (client: SqlClient.SqlClient, policy: DeliveryPolicy) => ({
  /**
   * Leases the component's next deliverable event: due, not leased by a live instance, and with
   * no earlier event about the same item still waiting (being delivered, retried or failed).
   */
  claim: (componentId: string, token: string) =>
    client<{
      seq: string
      event_id: string
      type: string
      event: DomainEvent
      attempts: number
    }>`
      update component_events e
      set lease_token = ${token}::uuid,
        lease_until = now() + ${policy.leaseMs}::int * interval '1 millisecond',
        attempts = e.attempts + 1
      from (
        select c.seq from component_events c
        where c.component_id = ${componentId} and c.failed_at is null and c.next_at <= now()
          and (c.lease_until is null or c.lease_until < now())
          and (c.item_id is null or not exists (
            select 1 from component_events b
            where b.component_id = c.component_id and b.item_id = c.item_id and b.seq < c.seq))
        order by c.seq
        limit 1
        for update skip locked
      ) picked
      where e.seq = picked.seq
      returning e.seq::text as seq, e.event_id, e.type, e.event, e.attempts`.pipe(
      Effect.map((rows): Delivery | undefined => {
        const row = rows[0]
        return row === undefined
          ? undefined
          : {
              seq: row.seq,
              eventId: row.event_id,
              type: row.type,
              event: row.event,
              attempts: row.attempts,
            }
      }),
      Effect.orDie,
    ),
  /** Extends the lease while the handler runs; `false` once it was lost. */
  renew: (delivery: Delivery, token: string) =>
    client`
      update component_events
      set lease_until = now() + ${policy.leaseMs}::int * interval '1 millisecond'
      where seq = ${delivery.seq}::bigint and lease_token = ${token}::uuid
      returning seq`.pipe(
      Effect.map((rows) => rows.length > 0),
      Effect.orDie,
    ),
  /** The component handled it: it leaves the queue. */
  settle: (delivery: Delivery, token: string) =>
    client`
      delete from component_events
      where seq = ${delivery.seq}::bigint and lease_token = ${token}::uuid`.pipe(
      Effect.asVoid,
      Effect.orDie,
    ),
  /** Given back untried (the component stopped while handling it): due again at once. */
  release: (delivery: Delivery, token: string) =>
    client`
      update component_events
      set lease_token = null, lease_until = null, attempts = attempts - 1, next_at = now()
      where seq = ${delivery.seq}::bigint and lease_token = ${token}::uuid`.pipe(
      Effect.asVoid,
      Effect.orDie,
    ),
  /** The handler failed: due again after a wait, or failed for good; `true` for the latter. */
  fail: (delivery: Delivery, token: string, error: string) =>
    client<{ failed: boolean }>`
      update component_events
      set lease_token = null, lease_until = null, last_error = ${error.slice(0, 2000)},
        next_at = now() + least(
          ${policy.retryMaxMs}::bigint,
          ${policy.retryMs}::bigint * power(2, least(attempts - 1, 30))::bigint
        ) * interval '1 millisecond',
        failed_at = case when attempts >= ${policy.attempts}::int then now() end
      where seq = ${delivery.seq}::bigint and lease_token = ${token}::uuid
      returning failed_at is not null as failed`.pipe(
      Effect.map((rows) => rows[0]?.failed === true),
      Effect.orDie,
    ),
})
