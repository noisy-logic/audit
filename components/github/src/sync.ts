/**
 * Keeping up when webhooks do not arrive. Every minute each app's delivery log is read with the
 * app's token: deliveries missing here (GitHub could not reach this server, or one was lost) are
 * fetched with their payload and handled like webhooks. When the log cannot be read either, the
 * repositories that cards or tracking point at are polled with conditional requests, which cost
 * nothing against the limit while nothing changed. The admin sees which way is active.
 *
 * Whatever the way, public repositories are asked about again every so often: one made private
 * without an event reaching us (outside every installation, or while events failed) closes then.
 */
import type { ServerHost } from "@audit/component-sdk/server"
import type { Accounts } from "./accounts.ts"
import type { App, Apps } from "./apps.ts"
import { endpoints, nextPage } from "./client.ts"
import type { Deliveries } from "./deliveries.ts"
import type { Events } from "./events.ts"
import type { GitHubTimings } from "./options.ts"
import type { Repository } from "./repositories.ts"

export const SYNC_JOB = "sync"

export type Mode = "webhooks" | "delivery_log" | "polling" | "none"

export interface Health {
  readonly mode: Mode
  readonly healthy: boolean
  readonly lastWebhookAt: Date | null
  readonly lastLogAt: Date | null
  readonly lastPollAt: Date | null
  readonly lastError: string | null
  readonly lastErrorAt: Date | null
}

interface HealthRow {
  readonly last_webhook_at: Date | null
  readonly last_log_at: Date | null
  readonly last_log_status: number | null
  readonly last_poll_at: Date | null
  readonly last_error: string | null
  readonly last_error_at: Date | null
}

/** The delivery log is read every minute; older than this, it is not working. */
const RECENT_MS = 5 * 60_000
/** GitHub keeps deliveries for redelivery this long; older ones are not asked for. */
const LOG_DAYS_MS = 3 * 24 * 60 * 60_000
const LOG_PAGES = 3
/** A delivery read back from the log carries its payload, which GitHub caps at 25 MB. */
const DELIVERY_BYTES = 26 * 1024 * 1024
/** Public repositories asked about again per run, the longest unchecked first. */
const RECHECKS = 100

export const healthOf = (row: HealthRow, timings: GitHubTimings, now: number): Health => {
  const recent = (at: Date | null, ms: number) => at !== null && at.getTime() + ms > now
  const reached =
    recent(row.last_webhook_at, timings.webhookQuietMs) ||
    (row.last_log_status !== null &&
      row.last_log_status >= 200 &&
      row.last_log_status < 300 &&
      recent(row.last_log_at, RECENT_MS))
  const mode: Mode = reached
    ? "webhooks"
    : recent(row.last_log_at, RECENT_MS)
      ? "delivery_log"
      : recent(row.last_poll_at, RECENT_MS)
        ? "polling"
        : "none"
  // The way in use failed after its last success: it is not working right now.
  const lastSuccess =
    mode === "polling" ? row.last_poll_at : mode === "delivery_log" ? row.last_log_at : null
  const failing =
    lastSuccess !== null && row.last_error_at !== null && row.last_error_at > lastSuccess
  return {
    mode,
    healthy: mode !== "none" && !failing,
    lastWebhookAt: row.last_webhook_at,
    lastLogAt: row.last_log_at,
    lastPollAt: row.last_poll_at,
    lastError: row.last_error,
    lastErrorAt: row.last_error_at,
  }
}

interface LogEntry {
  readonly id: number
  readonly guid: string
  readonly delivered_at: string
  readonly status_code: number
  readonly event: string
}

export class Sync {
  constructor(
    private readonly host: ServerHost,
    private readonly apps: Apps,
    private readonly accounts: Accounts,
    private readonly deliveries: Deliveries,
    private readonly events: Events,
    private readonly timings: GitHubTimings,
    private readonly now: () => number,
  ) {}

  async health(app: string): Promise<Health> {
    const [row] = await this.host.db.query<HealthRow>("select * from apps where id = $1", [app])
    return healthOf(row!, this.timings, this.now())
  }

  /**
   * Whether events about a repository reach this server (webhooks or the log of the app whose
   * installation reads it), so its cards and answers can live long. None come for a repository
   * outside every installation, nor through another app that works.
   */
  async eventsReach(repository: Repository | null): Promise<boolean> {
    if (repository === null || repository.app === null || repository.installation === null)
      return false
    const [row] = await this.host.db.query<HealthRow>(
      `select a.* from apps a join installations i on i.app = a.id
       where a.id = $1 and i.id = $2 and i.confirmed_at is not null and not i.suspended`,
      [repository.app, repository.installation],
    )
    if (row === undefined) return false
    const mode = healthOf(row, this.timings, this.now()).mode
    return mode === "webhooks" || mode === "delivery_log"
  }

  async run(signal: AbortSignal): Promise<void> {
    for (const app of await this.apps.list()) {
      if (signal.aborted) return
      // An app on an Enterprise host no longer configured asks GitHub for nothing.
      if (!this.apps.configured(app.host)) continue
      try {
        await this.readLog(app, signal)
      } catch (error) {
        await this.failed(app, error)
        try {
          await this.poll(app, signal)
        } catch (pollError) {
          await this.failed(app, pollError)
        }
      }
    }
    await this.deliveries.drain((delivery) => this.events.handle(delivery, signal), signal)
    await this.recheckPublic(signal)
    await this.accounts.retryRevocations()
    await this.deliveries.prune(this.timings.deliveryKeepMs)
    await this.host.db.query("delete from states where expires_at < now()")
  }

  private async failed(app: App, error: unknown) {
    const message = error instanceof Error ? error.message : String(error)
    await this.host.db.query(
      "update apps set last_error = $2, last_error_at = now() where id = $1",
      [app.id, message.slice(0, 500)],
    )
  }

  /** Takes deliveries this server has not seen from the app's delivery log. */
  private async readLog(app: App, signal: AbortSignal): Promise<void> {
    const credential = await this.apps.jwt(app)
    const api = endpoints(app.host).api
    let url: string | null = `${api}/app/hook/deliveries?per_page=100`
    let newestStatus: number | null = null
    for (let page = 0; url !== null && page < LOG_PAGES; page++) {
      const reply = await this.apps.client.request(url, { credential, signal })
      if (reply.status !== 200 || !Array.isArray(reply.body)) {
        throw new Error(`The delivery log answered ${reply.status}`)
      }
      const entries = (reply.body as ReadonlyArray<LogEntry>).filter(
        (entry) => Date.parse(entry.delivered_at) + LOG_DAYS_MS > this.now(),
      )
      if (page === 0) newestStatus = entries[0]?.status_code ?? null
      const known = await this.deliveries.known(entries.map((entry) => entry.guid))
      const missing = entries.filter((entry) => !known.has(entry.guid))
      // The log lists redeliveries again under the same guid: fetch each guid once.
      const seen = new Set<string>()
      for (const entry of missing.toReversed()) {
        if (seen.has(entry.guid)) continue
        seen.add(entry.guid)
        const detail = await this.apps.client.request(`${api}/app/hook/deliveries/${entry.id}`, {
          credential,
          signal,
          maxBytes: DELIVERY_BYTES,
        })
        const body = detail.body as {
          request?: { payload?: Record<string, unknown> | null }
        } | null
        const payload = body?.request?.payload
        if (detail.status !== 200 || payload === null || payload === undefined) continue
        await this.deliveries.accept({
          id: entry.guid,
          app: app.id,
          event: entry.event,
          payload,
          source: "log",
        })
      }
      if (missing.length === 0 || entries.length < (reply.body as ReadonlyArray<unknown>).length)
        break
      url = nextPage(reply.link, app.host)
    }
    await this.host.db.query(
      "update apps set last_log_at = now(), last_log_status = $2 where id = $1",
      [app.id, newestStatus ?? 200],
    )
  }

  /** Public repositories not asked about for a while, with a conditional request each. */
  private async recheckPublic(signal: AbortSignal): Promise<void> {
    const due = await this.host.db.query<{
      host: string
      id: string
      etag: string | null
      app: string | null
      installation: string | null
    }>(
      `select r.host, r.id, r.etag, r.app, r.installation from repositories r
       where r.private = false and r.checked_at < $1 and r.host in (select host from apps)
       order by r.checked_at limit ${RECHECKS}`,
      [new Date(this.now() - this.timings.publicRecheckMs)],
    )
    for (const row of due) {
      if (signal.aborted) return
      try {
        const reader = await this.apps.readerFor(
          row.host,
          {
            app: row.app,
            installation: row.installation === null ? null : Number(row.installation),
          },
          signal,
        )
        if (reader === null) continue
        await this.events.recheck(row.host, Number(row.id), reader.credential, row.etag, signal)
      } catch (error) {
        this.host.log.warn("Checking a public repository again failed", { error: String(error) })
      }
    }
  }

  /**
   * Polls the repositories cards point at, for when neither webhooks nor the delivery log work:
   * their metadata (a rename, a change of visibility) and their issues and pull requests updated
   * since the last poll.
   */
  private async poll(app: App, signal: AbortSignal): Promise<void> {
    const repositories = await this.host.db.query<{
      id: string
      etag: string | null
      installation: string
      account_login: string
    }>(
      `select distinct r.id, r.etag, r.installation, i.account_login from repositories r
       join installations i on i.app = r.app and i.id = r.installation
       where r.app = $1 and i.confirmed_at is not null and not i.suspended
         and (exists (select 1 from cards c where c.host = r.host and c.repository = r.id)
           or exists (select 1 from tracked t where t.host = r.host and t.repository = r.id))`,
      [app.id],
    )
    const api = endpoints(app.host).api
    for (const row of repositories) {
      if (signal.aborted) return
      if (!(await this.apps.inUse(app.host, row.account_login))) continue
      const id = Number(row.id)
      const credential = await this.apps.installationCredential(
        app,
        Number(row.installation),
        signal,
      )
      await this.events.recheck(app.host, id, credential, row.etag, signal)
      const [state] = await this.host.db.query<{ etag: string | null; since: Date | null }>(
        "select etag, since from polls where host = $1 and repository = $2",
        [app.host, id],
      )
      const since = state?.since ?? new Date(this.now() - 60 * 60_000)
      const reply = await this.apps.client.request(
        `${api}/repositories/${id}/issues?state=all&sort=updated&direction=desc&per_page=100&since=${since.toISOString()}`,
        { credential, signal, etag: state?.etag ?? null },
      )
      if (reply.status === 200 && Array.isArray(reply.body)) {
        const items = reply.body as ReadonlyArray<{ number: number; updated_at: string }>
        const numbers = items.map((item) => item.number)
        if (numbers.length > 0) await this.events.itemsChanged(app.host, id, numbers, signal)
        const newest = items.reduce(
          (at, item) => Math.max(at, Date.parse(item.updated_at)),
          since.getTime(),
        )
        await this.host.db.query(
          `insert into polls (host, repository, etag, since, polled_at) values ($1, $2, $3, $4, now())
           on conflict (host, repository) do update set etag = excluded.etag, since = excluded.since, polled_at = now()`,
          [app.host, id, reply.etag, new Date(newest)],
        )
      }
    }
    await this.host.db.query("update apps set last_poll_at = now() where id = $1", [app.id])
  }
}
