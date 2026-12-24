/**
 * The mail component's server: each person connects their own IMAP/SMTP accounts; mail is private
 * to them. Routes, the outbox job, the safety-net sync and the search provider are registered on
 * activation, and every account's connection starts (and IDLEs on the inbox) until deactivation.
 */
import { defineServer, type ComponentServer, type ServerHost } from "@audit/component-sdk/server"
import type { Dialer } from "./accounts/connect.ts"
import { systemDiscovery } from "./accounts/discovery.ts"
import { markAnsweredLocally } from "./actions.ts"
import { type OutboxDeps, runSendJob, SEND_JOB } from "./compose/outbox.ts"
import type { MailContext } from "./context.ts"
import type { ProxyOptions } from "./media/proxy.ts"
import { signingKey } from "./media/signing.ts"
import { DEFAULT_LIMITS, DEFAULT_TIMINGS, type MailOptions } from "./options.ts"
import { accountRoutes } from "./routes/accounts.ts"
import { draftRoutes } from "./routes/drafts.ts"
import { hookRoutes } from "./routes/hooks.ts"
import { messageRoutes } from "./routes/messages.ts"
import { searchMessages } from "./search.ts"
import { type Account, allAccounts } from "./store/accounts.ts"
import { Limiter, Sessions } from "./sync/session.ts"
import type { SyncDeps } from "./sync/sync.ts"

export const SYNC_JOB = "sync"

/** Notifications for new inbox mail, at most this many per sync pass; the rest fold into them. */
const NOTIFICATIONS_PER_PASS = 5

const PERMANENT_STATES = new Set(["auth_failed", "tls_failed", "host_not_allowed"])

export const createMailServer = (options: MailOptions = {}): ComponentServer => ({
  activate: async (host: ServerHost) => {
    const limits = { ...DEFAULT_LIMITS, ...options.limits }
    const timings = { ...DEFAULT_TIMINGS, ...options.timings }
    const appUrl = host.url.replace(/\/+$/, "")
    const dialer: Dialer = {
      net: host.net,
      greeting: new URL(appUrl).hostname,
      ...(options.ca === undefined ? {} : { ca: options.ca }),
      ...(options.dial === undefined ? {} : { dial: options.dial }),
    }
    const sync: SyncDeps = { db: host.db, limits, log: host.log }
    const publish: MailContext["publish"] = {
      accounts: (userId, accountId) =>
        host.realtime.publish(userId, "mail.accounts", { accountId }),
      folders: (userId, accountId, folderIds) =>
        host.realtime.publish(userId, "mail.folders", { accountId, folderIds }),
      drafts: (userId, accountId, draftId) =>
        host.realtime.publish(userId, "mail.drafts", { accountId, draftId }),
    }
    const sessions: Sessions = new Sessions({
      ...sync,
      dialer,
      secrets: host.secrets,
      timings,
      limiter: new Limiter(limits.concurrentOperations),
      changed: (account, folderIds) => publish.folders(account.userId, account.id, folderIds),
      accountChanged: (account) => publish.accounts(account.userId, account.id),
      arrived: async (account, messages) => {
        for (const message of messages.slice(-NOTIFICATIONS_PER_PASS)) {
          await host.notifications.send({
            userId: account.userId,
            title: message.fromName || message.fromAddress || account.email,
            body: message.subject || "(no subject)",
            path: `/thread/${message.threadId}`,
            groupKey: `mail:${account.id}:inbox`,
          })
        }
      },
    })
    const outbox: OutboxDeps = {
      db: host.db,
      jobs: host.jobs,
      secrets: host.secrets,
      dialer,
      sessions,
      limits,
      timings,
      log: host.log,
      draftChanged: (account, draftId) => publish.drafts(account.userId, account.id, draftId),
      markAnswered: async (account, messageId) => {
        if (await markAnsweredLocally(host.db, messageId)) await sessions.of(account).requestFlush()
      },
    }
    const proxy: ProxyOptions = {
      net: host.net,
      maxBytes: limits.imageBytes,
      timeoutMs: limits.imageTimeoutMs,
      ...(options.ca === undefined ? {} : { ca: options.ca }),
      ...(options.dial === undefined ? {} : { dial: options.dial }),
    }
    const ctx: MailContext = {
      host,
      limits,
      timings,
      dialer,
      discovery: options.discovery ?? systemDiscovery,
      sessions,
      sync,
      outbox,
      proxy,
      imageOrigin: `${appUrl}/hooks/${host.id}/`,
      signingKey: await signingKey(host.secrets),
      publish,
    }

    accountRoutes(ctx)
    messageRoutes(ctx)
    draftRoutes(ctx)
    hookRoutes(ctx)

    host.jobs.handle(SEND_JOB, (data) => runSendJob(outbox, data))

    /** Whether the account's owner is still an active member; removed members' sessions stop. */
    const active = async (account: Account): Promise<boolean> =>
      (await host.users.get(account.userId)) !== null

    host.jobs.handle(SYNC_JOB, async () => {
      await host.db.query(
        `delete from drafts where state = 'sent' and updated_at < now() - interval '7 days'`,
      )
      for (const account of await allAccounts(host.db)) {
        if (!(await active(account))) {
          await sessions.stop(account.id)
          continue
        }
        if (!PERMANENT_STATES.has(account.state)) sessions.of(account).requestSyncAll()
      }
    })
    await host.jobs.schedule(SYNC_JOB, timings.syncCron)

    host.search.provide(async ({ userId, text, limit }) => {
      const rows = await searchMessages(host.db, {
        userId,
        text,
        accountId: null,
        cursor: null,
        limit,
      })
      return rows.map((row) => ({
        id: row.id,
        title: row.subject || "(no subject)",
        snippet: `${row.from_name || row.from_address}: ${row.snippet}`.slice(0, 300),
        path: `/thread/${row.thread_id}`,
        updatedAt: new Date(row.received_at),
      }))
    })

    if (options.startSessions !== false) {
      for (const account of await allAccounts(host.db)) {
        if (!PERMANENT_STATES.has(account.state) && (await active(account)))
          sessions.of(account).start()
      }
    }

    return () => sessions.stopAll()
  },
})

export default defineServer(createMailServer())
