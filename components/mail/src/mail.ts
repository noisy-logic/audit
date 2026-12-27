/**
 * The mail component's server: each person connects their own IMAP/SMTP accounts; mail is private
 * to them. Routes, the outbox job, the safety-net sync, the member watch and the search provider
 * are registered on activation, and every account's connection starts (and IDLEs on the inbox)
 * until deactivation.
 *
 * `createMailServer(options)` takes the test seams of `MailOptions`; the package's entry
 * (`server.ts`) passes none, so a built package cannot switch them on.
 */
import type { ComponentServer, ServerHost } from "@audit/component-sdk/server"
import type { Dialer } from "./accounts/connect.ts"
import { systemDiscovery } from "./accounts/discovery.ts"
import { markAnsweredLocally } from "./actions.ts"
import { type OutboxDeps, runSendJob, SEND_JOB, sweepOutbox } from "./compose/outbox.ts"
import type { MailContext } from "./context.ts"
import type { ProxyOptions } from "./media/proxy.ts"
import { signingKey } from "./media/signing.ts"
import { DEFAULT_LIMITS, DEFAULT_TIMINGS, type MailOptions } from "./options.ts"
import { accountRoutes } from "./routes/accounts.ts"
import { draftRoutes } from "./routes/drafts.ts"
import { peopleRoutes } from "./routes/people.ts"
import { hookRoutes } from "./routes/hooks.ts"
import { messageRoutes } from "./routes/messages.ts"
import { searchMessages } from "./search.ts"
import { type Account, accountsOf, allAccounts } from "./store/accounts.ts"
import { PERMANENT, Sessions, Slots } from "./sync/session.ts"
import type { SyncDeps } from "./sync/sync.ts"

export const SYNC_JOB = "sync"

/** Notifications for new inbox mail, at most this many per sync pass; the rest fold into them. */
const NOTIFICATIONS_PER_PASS = 5

/** A notification title: trimmed, one line, at most 200 characters as the host requires. */
const titleOf = (text: string): string => text.replace(/\s+/g, " ").trim().slice(0, 200)

export const createMailServer = (options: MailOptions = {}): ComponentServer => ({
  activate: async (host: ServerHost) => {
    const limits = { ...DEFAULT_LIMITS, ...options.limits }
    const timings = { ...DEFAULT_TIMINGS, ...options.timings }
    const appUrl = host.url.replace(/\/+$/, "")
    const net = options.net ?? host.net
    const dialer: Dialer = {
      net,
      greeting: new URL(appUrl).hostname,
      ...(options.ca === undefined ? {} : { ca: options.ca }),
      ...(options.dial === undefined ? {} : { dial: options.dial }),
    }
    const sync: SyncDeps = { db: host.db, limits, log: host.log }
    const publish: MailContext["publish"] = {
      accounts: (userId, accountId) =>
        host.realtime.publish({ to: "user", userId }, "mail.accounts", { accountId }),
      folders: (userId, accountId, folderIds, refused) =>
        host.realtime.publish(
          { to: "user", userId },
          "mail.folders",
          refused === undefined
            ? { accountId, folderIds }
            : {
                accountId,
                folderIds,
                // The host takes at most 8 KiB of data: the first ids are enough to say what was undone.
                refused: { action: refused.action, messageIds: refused.messageIds.slice(0, 150) },
              },
        ),
      drafts: (userId, accountId, draftId) =>
        host.realtime.publish({ to: "user", userId }, "mail.drafts", { accountId, draftId }),
    }
    const sessions: Sessions = new Sessions({
      ...sync,
      dialer,
      secrets: host.secrets,
      timings,
      slots: new Slots(limits.concurrentOperations, limits.operationsPerUser),
      changed: (account, folderIds) => publish.folders(account.userId, account.id, folderIds),
      refused: (account, refusal) =>
        publish.folders(account.userId, account.id, refusal.folderIds, refusal),
      accountChanged: (account) => publish.accounts(account.userId, account.id),
      arrived: async (account, messages) => {
        for (const message of messages.slice(-NOTIFICATIONS_PER_PASS)) {
          // One refused notification must not drop the others.
          await host.notifications
            .send({
              userId: account.userId,
              title:
                titleOf(message.fromName) || titleOf(message.fromAddress) || titleOf(account.email),
              body: (message.subject.trim() || "(no subject)").slice(0, 2000),
              path: `/thread/${message.threadId}?message=${message.id}`,
              groupKey: `mail:${account.id}:inbox`,
            })
            .catch((error: unknown) =>
              host.log.warn("A new-mail notification was refused", {
                accountId: account.id,
                error: String(error),
              }),
            )
        }
      },
    })
    const outbox: OutboxDeps = {
      db: host.db,
      jobs: host.jobs,
      secrets: host.secrets,
      users: host.people,
      notifications: host.notifications,
      dialer,
      sessions,
      limits,
      timings,
      log: host.log,
      draftChanged: (account, draftId) => publish.drafts(account.userId, account.id, draftId),
      markAnswered: async (account, messageId) => {
        if (!(await markAnsweredLocally(host.db, messageId))) return
        // Not awaited: the send job must not wait for the account's connection.
        void sessions
          .of(account)
          .requestFlush()
          .catch(() => {})
      },
    }
    const proxy: ProxyOptions = {
      net,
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
    peopleRoutes(ctx)
    hookRoutes(ctx)

    // Inside the lease: the time limit plus the host's grace after it is shorter than `sendLeaseMs`.
    host.jobs.handle(SEND_JOB, (data, { signal }) => runSendJob(outbox, data, signal), {
      timeLimitMs: 2 * 60_000,
    })

    /** Whether the account's owner is still an active member. */
    const active = async (account: Account): Promise<boolean> =>
      (await host.people.get(account.userId)) !== null

    /** Whether a refused account is due another try (it may have been a passing failure). */
    const retryDue = (account: Account): boolean =>
      Date.now() - account.stateChangedAt.getTime() >=
      (account.state === "auth_failed" ? timings.refusedRetryMs : timings.refusedRetryMs / 6)

    // The job only starts work: syncs run on the accounts' connections, so a long sync never
    // holds up `send`, which runs in the same one-at-a-time queue.
    host.jobs.handle(SYNC_JOB, async () => {
      await host.db.query(
        `delete from drafts where state = 'sent' and updated_at < now() - interval '7 days'`,
      )
      await sweepOutbox(outbox)
      for (const account of await allAccounts(host.db)) {
        if (!(await active(account))) {
          await sessions.stop(account.id)
          continue
        }
        if (!PERMANENT.has(account.state) || retryDue(account)) {
          sessions.of(account).requestSyncAll()
        }
      }
    })
    await host.jobs.schedule(SYNC_JOB, timings.syncCron)

    // A member deactivated or removed: their connections stop at once (the cron is the backup).
    host.events.on("MembersChanged", async (event) => {
      const userId = event.data["userId"]
      if (typeof userId !== "string" || (await host.people.get(userId)) !== null) return
      for (const account of await accountsOf(host.db, userId)) await sessions.stop(account.id)
    })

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
        path: `/thread/${row.thread_id}?message=${row.id}`,
        updatedAt: new Date(row.received_at),
      }))
    })

    if (options.startSessions !== false) {
      for (const account of await allAccounts(host.db)) {
        if ((!PERMANENT.has(account.state) || retryDue(account)) && (await active(account))) {
          sessions.of(account).start()
        }
      }
    }

    return () => sessions.stopAll()
  },
})
