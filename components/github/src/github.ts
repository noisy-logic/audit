/**
 * The GitHub component's server: GitHub Apps registered from the admin page through the manifest
 * flow, people's own GitHub accounts, cards for addresses of GitHub things, webhooks and the
 * delivery log. Read-only on GitHub.
 *
 * `createGitHubServer(options)` takes the test seams of `GitHubOptions`; the package's entry
 * (`server.ts`) passes only what the operator configured, so a built package cannot point GitHub's
 * requests anywhere else.
 */
import type { ComponentServer, ServerHost } from "@audit/component-sdk/server"
import { Accounts } from "./accounts.ts"
import { Apps } from "./apps.ts"
import { Cards } from "./cards.ts"
import { GitHubClient, networkTransport } from "./client.ts"
import { Deliveries, PROCESS_JOB, signatureMatches } from "./deliveries.ts"
import { Events, LINK } from "./events.ts"
import { Installations } from "./installations.ts"
import { linkProvider, LOOKUP_JOB, type Lookup } from "./links.ts"
import { DEFAULT_TIMINGS, type GitHubOptions } from "./options.ts"
import { Policy } from "./policy.ts"
import { Repositories, type Repository } from "./repositories.ts"
import { registerRoutes } from "./routes.ts"
import { States } from "./states.ts"
import { Sync, SYNC_JOB } from "./sync.ts"
import { Tracking, TRACK_JOB } from "./tracking.ts"
import { registerTrackingRoutes } from "./tracking-routes.ts"
import { Visibility } from "./visibility.ts"

/** GitHub sends payloads up to 25 MB. */
const WEBHOOK_BYTES = 25 * 1024 * 1024
/**
 * Webhook bodies read at once by this process. Past it a delivery is refused with 503; it stays
 * in the app's delivery log, which the sync job reads back.
 */
const WEBHOOK_READS = 4
const DELIVERY_ID = /^[0-9a-f-]{8,64}$/i
const EVENT_NAME = /^[a-z_]{1,64}$/
const SIGNATURE = /^sha256=[0-9a-f]{64}$/

export const createGitHubServer = (options: GitHubOptions = {}): ComponentServer => ({
  activate: async (host: ServerHost) => {
    const timings = { ...DEFAULT_TIMINGS, ...options.timings }
    const now = Date.now
    const transport =
      options.transport ?? networkTransport(host.net, new Set(options.privateHosts ?? []))
    const client = new GitHubClient(transport, timings.requestMs, now)
    const policy = new Policy(host)
    const apps = new Apps(host, client, policy, timings, now)
    const repositories = new Repositories(host, apps)
    const deliveries = new Deliveries(host)
    // Cards and answers about visibility live longer while events about their repository arrive.
    const eventsReach = (repository: Repository | null) => sync.eventsReach(repository)
    const accounts = new Accounts(host, apps, policy, timings, now, async (userId) => {
      await visibility.forget({ userId })
      await host.links.invalidateViewer(userId, LINK)
      await tracking.personChanged(userId)
    })
    const visibility = new Visibility(host, apps, accounts, repositories, timings, now, eventsReach)
    const cards = new Cards(
      host,
      apps,
      repositories,
      async (repository) =>
        (await eventsReach(repository)) ? timings.cardWithEventsMs : timings.cardWithoutEventsMs,
      now,
    )
    // Installations changed: everyone's answers about the host go, and tracking looks again.
    const changedHost = (name: string) => events.everyone(name)
    const installations = new Installations(host, apps, repositories, policy, changedHost)
    const events = new Events(host, apps, accounts, repositories, installations, cards, visibility)
    const sync = new Sync(host, apps, accounts, deliveries, events, timings, now)
    const tracking = new Tracking(host, apps, accounts, repositories, visibility, policy)
    events.onItemsChanged((name, repository, numbers, signal) =>
      tracking.itemsChanged(name, repository, numbers, signal),
    )
    events.onAccessChanged((name) => tracking.accessChanged(name))

    await policy.load()
    await repositories.load()
    // Someone deleted while the component was off kept their grant and its copy: revoked now.
    for (const { user_id } of await host.db.query<{ user_id: string }>(
      "select distinct user_id from accounts",
    ))
      await accounts.revokeInactive(user_id)
    host.settings.onChange(async (change) => {
      if (change.scope === "workspace") await policy.load()
    })
    // Other instances learn new repository names too, so their keys use ids as well.
    const reload = setInterval(() => {
      repositories
        .load()
        .catch((error: unknown) =>
          host.log.warn("Reloading repository names failed", { error: String(error) }),
        )
    }, 60_000)

    host.links.provide(
      LINK,
      linkProvider({ host, apps, accounts, repositories, cards, visibility, policy, eventsReach }),
    )

    let reading = 0
    host.http.hook(
      "POST",
      "/webhook/:app",
      async ({ request, params }) => {
        // Everything the headers can refuse is refused before a byte of the body is read.
        const signature = request.headers.get("x-hub-signature-256") ?? ""
        if (!SIGNATURE.test(signature)) return new Response(null, { status: 401 })
        const id = request.headers.get("x-github-delivery") ?? ""
        const event = request.headers.get("x-github-event") ?? ""
        if (!DELIVERY_ID.test(id) || !EVENT_NAME.test(event))
          return new Response(null, { status: 400 })
        const app = await apps.get(params.app ?? "")
        const secret = app === null ? null : await apps.secret(app.id, "webhook_secret")
        if (app === null || secret === null) return new Response(null, { status: 404 })
        if (reading >= WEBHOOK_READS)
          return new Response(null, { status: 503, headers: { "retry-after": "60" } })
        reading++
        let raw: Uint8Array
        try {
          raw = new Uint8Array(await request.arrayBuffer())
        } finally {
          reading--
        }
        if (!signatureMatches(secret, raw, signature)) return new Response(null, { status: 401 })
        let payload: Record<string, unknown>
        try {
          payload = JSON.parse(new TextDecoder().decode(raw)) as Record<string, unknown>
        } catch {
          return new Response(null, { status: 400 })
        }
        await host.db.query("update apps set last_webhook_at = now() where id = $1", [app.id])
        await deliveries.accept({ id, app: app.id, event, payload, source: "webhook" })
        return new Response(null, { status: 202 })
      },
      { maxBodyBytes: WEBHOOK_BYTES },
    )

    host.jobs.handle(PROCESS_JOB, async (_data, { signal }) => {
      await deliveries.drain((delivery) => events.handle(delivery, signal), signal)
    })
    host.jobs.handle(LOOKUP_JOB, async (data, { signal }) => {
      const lookup = data as Lookup
      if (!policy.hosts.has(lookup.host)) return
      if (await repositories.lookUpPublic(lookup.host, lookup.repo, timings.visibilityMs, signal))
        await host.links.invalidate(LINK, [lookup.key])
    })
    host.jobs.handle(SYNC_JOB, async (_data, { signal }) => sync.run(signal), {
      timeLimitMs: 5 * 60_000,
    })

    host.events.on(
      "MembersChanged",
      async (event) => {
        await accounts.revokeInactive(event.data.userId)
        await tracking.personChanged(event.data.userId)
      },
      { durable: true },
    )

    host.jobs.handle(TRACK_JOB, async (data, { signal }) => tracking.run(data, signal))
    host.events.on("TaskChanged", (event) => tracking.taskChanged(event), { durable: true })
    host.delegations.onRevoked(({ userId }) => tracking.revoked(userId))
    registerTrackingRoutes(host, tracking)

    registerRoutes({
      host,
      apps,
      accounts,
      installations,
      policy,
      states: new States(host, timings.stateMs, now),
      health: (app) => sync.health(app),
    })

    return async () => {
      clearInterval(reload)
    }
  },
})
