/**
 * Webhook deliveries. A delivery is verified over its raw bytes (HMAC-SHA256 with the app's
 * webhook secret, compared in constant time) before anything parses it, stored once (by its
 * delivery id, and by its body's hash so a captured body sent again under a new id is dropped),
 * and handled later by the `process` job, which takes one delivery at a time. The same table
 * takes deliveries read back from the app's delivery log, so a delivery that reached us both
 * ways is handled once. A delivery that fails waits, with back-off, while the ones behind it go on.
 */
import type { ServerHost } from "@audit/component-sdk/server"
import { createHash, createHmac, timingSafeEqual } from "node:crypto"
import { changesAccess } from "./events.ts"

export const PROCESS_JOB = "process"

/**
 * A delivery that only refreshes cards gives up after failing this often: the cards are fetched
 * again within a day anyway. One that can take access away never gives up.
 */
const MAX_ATTEMPTS = 5

export const signatureMatches = (
  secret: string,
  body: Uint8Array,
  header: string | null,
): boolean => {
  if (header === null || !header.startsWith("sha256=")) return false
  const given = Buffer.from(header.slice("sha256=".length), "hex")
  const expected = createHmac("sha256", secret).update(body).digest()
  return given.length === expected.length && timingSafeEqual(given, expected)
}

export interface Delivery {
  readonly id: string
  readonly app: string
  readonly event: string
  readonly payload: Readonly<Record<string, unknown>>
}

export class Deliveries {
  constructor(private readonly host: ServerHost) {}

  /** Stores a delivery unless it is known; `true` when it is new. */
  async accept(
    delivery: Delivery & { readonly body: Uint8Array | string; readonly source: "webhook" | "log" },
  ): Promise<boolean> {
    const hash = createHash("sha256").update(delivery.body).digest("hex")
    const inserted = await this.host.db.query(
      `insert into deliveries (id, app, event, body_hash, payload, source) values ($1, $2, $3, $4, $5::text::jsonb, $6)
       on conflict do nothing returning id`,
      [
        delivery.id,
        delivery.app,
        delivery.event,
        hash,
        JSON.stringify(delivery.payload),
        delivery.source,
      ],
    )
    if (inserted.length === 0) return false
    await this.host.jobs.enqueue(PROCESS_JOB, {}, { singletonKey: PROCESS_JOB })
    return true
  }

  async known(ids: ReadonlyArray<string>): Promise<ReadonlySet<string>> {
    const rows = await this.host.db.query<{ id: string }>(
      "select id from deliveries where id = any($1)",
      [ids],
    )
    return new Set(rows.map((row) => row.id))
  }

  /**
   * Handles waiting deliveries in the order they arrived, until none is left or `signal` stops
   * it. The payload is dropped once handled; the id stays for deduplication.
   */
  async drain(handle: (delivery: Delivery) => Promise<void>, signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      const [row] = await this.host.db.query<{
        id: string
        app: string
        event: string
        payload: Record<string, unknown> | string
        attempts: number
      }>(
        `update deliveries set claimed_at = now(), attempts = attempts + 1
         where id = (
           select id from deliveries
           where processed_at is null and (claimed_at is null or claimed_at < now() - interval '5 minutes')
             and (retry_at is null or retry_at <= now())
           order by received_at limit 1 for update skip locked)
         returning id, app, event, payload, attempts`,
      )
      if (row === undefined) return
      const payload =
        typeof row.payload === "string"
          ? (JSON.parse(row.payload) as Record<string, unknown>)
          : row.payload
      try {
        await handle({ id: row.id, app: row.app, event: row.event, payload })
        await this.host.db.query(
          "update deliveries set processed_at = now(), payload = null, error = null where id = $1",
          [row.id],
        )
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        this.host.log.warn("Handling a GitHub delivery failed", {
          event: row.event,
          error: message,
        })
        // Retried 30 seconds later, doubling up to half an hour; the sync job drains each minute.
        await this.host.db.query(
          row.attempts >= MAX_ATTEMPTS && !changesAccess(row.event)
            ? "update deliveries set processed_at = now(), payload = null, error = $2 where id = $1"
            : `update deliveries set claimed_at = null, error = $2,
                 retry_at = now() + make_interval(secs => least(30 * power(2, attempts - 1), 1800))
               where id = $1`,
          [row.id, message.slice(0, 500)],
        )
      }
    }
  }

  async pending(): Promise<boolean> {
    const rows = await this.host.db.query(
      "select 1 from deliveries where processed_at is null limit 1",
    )
    return rows.length > 0
  }

  async prune(keepMs: number): Promise<void> {
    await this.host.db.query(
      "delete from deliveries where processed_at is not null and received_at < $1",
      [new Date(Date.now() - keepMs)],
    )
  }
}
