/**
 * One IMAP connection per account. Work on it runs one task at a time, and at most
 * `concurrentOperations` tasks run across all accounts. Between tasks the connection sits in the
 * inbox, where imapflow IDLEs; new mail there triggers an inbox sync. A dropped connection
 * reconnects with exponential backoff and jitter; a refused password or certificate stops
 * retrying until the account changes, and the scheduled sync stays the safety net.
 */
import type { ComponentSecrets } from "@audit/component-sdk/server"
import type { ImapFlow, MailboxObject } from "imapflow"
import { classify, ConnectError, type Dialer, openImap } from "../accounts/connect.ts"
import { loadAuth, MissingCredentials } from "../accounts/auth.ts"
import { flushActions } from "../actions.ts"
import type { MailTimings } from "../options.ts"
import { type Account, accountById, setAccountState } from "../store/accounts.ts"
import { folderByRole } from "../store/folders.ts"
import { type NewMessage, type SyncDeps, syncFolder, syncFolderList } from "./sync.ts"

/** A counting semaphore. */
export class Limiter {
  private active = 0
  private readonly waiting: Array<() => void> = []

  constructor(private readonly size: number) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.size) {
      const { promise, resolve } = Promise.withResolvers<void>()
      this.waiting.push(resolve)
      await promise
    } else {
      this.active++
    }
    try {
      return await task()
    } finally {
      const next = this.waiting.shift()
      if (next === undefined) this.active--
      else next()
    }
  }
}

export interface SessionDeps extends SyncDeps {
  readonly dialer: Dialer
  readonly secrets: ComponentSecrets
  readonly timings: MailTimings
  readonly limiter: Limiter
  /** Folders whose contents changed; publishes to the person's tabs. */
  readonly changed: (account: Account, folderIds: ReadonlyArray<string>) => Promise<void>
  /** Unread mail arrived in the inbox. */
  readonly arrived: (account: Account, messages: ReadonlyArray<NewMessage>) => Promise<void>
  readonly accountChanged: (account: Account) => Promise<void>
}

/** Errors that retrying will not fix: the person has to change the account. */
const PERMANENT = new Set(["auth_failed", "tls_failed", "host_not_allowed"])

export class AccountSession {
  private client: ImapFlow | null = null
  private connecting: Promise<ImapFlow> | null = null
  private chain: Promise<unknown> = Promise.resolve()
  private stopped = false
  private attempt = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private inboxTimer: ReturnType<typeof setTimeout> | null = null
  private inboxQueued = false

  constructor(
    private readonly deps: SessionDeps,
    private account: Account,
  ) {}

  get accountId(): string {
    return this.account.id
  }

  /** Connects, syncs everything, and stays connected in the inbox. */
  start(): void {
    this.requestSyncAll()
  }

  /**
   * Runs `task` with a connected client: one task at a time for the account and bounded overall.
   * `hold`, if returned, keeps the connection busy until it settles (a streaming download).
   */
  run<T>(task: (client: ImapFlow) => Promise<T>): Promise<T> {
    return this.runHeld(async (client) => ({ value: await task(client), hold: Promise.resolve() }))
  }

  runHeld<T>(
    task: (client: ImapFlow) => Promise<{ readonly value: T; readonly hold: Promise<void> }>,
  ): Promise<T> {
    const {
      promise: value,
      resolve: resolveValue,
      reject: rejectValue,
    } = Promise.withResolvers<T>()
    const slot = this.chain.then(() =>
      this.deps.limiter.run(async () => {
        let hold: Promise<void> = Promise.resolve()
        try {
          if (this.stopped) throw new Error("The mail connection is closed")
          const client = await this.connected()
          const result = await task(client)
          hold = result.hold
          resolveValue(result.value)
        } catch (error) {
          rejectValue(error)
          return
        }
        await hold.catch(() => {})
        await this.backToInbox()
      }),
    )
    this.chain = slot.catch(() => {})
    return value
  }

  /** Syncs the inbox soon; repeated calls within the debounce fold into one. */
  requestInboxSync(): void {
    if (this.stopped || this.inboxTimer !== null) return
    this.inboxTimer = setTimeout(() => {
      this.inboxTimer = null
      if (this.inboxQueued) return
      this.inboxQueued = true
      void this.run(async (client) => {
        this.inboxQueued = false
        await this.syncInbox(client)
      }).catch(() => {
        this.inboxQueued = false
      })
    }, this.deps.timings.idleDebounceMs)
  }

  /** Sends pending actions, then syncs the folders they touched. */
  requestFlush(): Promise<void> {
    return this.run(async (client) => {
      const account = await this.current()
      const touched = await flushActions(this.deps, client, account)
      const folders = await syncFolderList(this.deps, client, account)
      const changed: Array<string> = []
      for (const folder of folders.filter(
        (entry) => touched.includes(entry.id) && entry.selectable,
      )) {
        const result = await syncFolder(this.deps, client, account, folder)
        if (result.changed) changed.push(folder.id)
      }
      if (changed.length > 0) await this.deps.changed(account, changed)
    })
  }

  /** Every folder: pending actions first, then the folder list, then each folder. */
  async syncAll(client: ImapFlow): Promise<void> {
    const account = await this.current()
    await flushActions(this.deps, client, account)
    const folders = await syncFolderList(this.deps, client, account)
    const order = ["inbox", "sent", "drafts", "archive", "trash", "junk"]
    const rank = (role: string | null) => {
      const index = order.indexOf(role ?? "")
      return index === -1 ? order.length : index
    }
    const changed: Array<string> = []
    for (const folder of folders
      .filter((entry) => entry.selectable)
      .toSorted((a, b) => rank(a.role) - rank(b.role))) {
      try {
        const result = await syncFolder(this.deps, client, account, folder)
        if (result.changed) changed.push(folder.id)
        if (result.arrived.length > 0) await this.deps.arrived(account, result.arrived)
      } catch (error) {
        if (!client.usable) throw error
        this.deps.log.warn("Mail folder sync failed", {
          accountId: account.id,
          folderId: folder.id,
          error: String(error),
        })
      }
    }
    await this.deps.db.query(`update accounts set last_sync_at = now() where id = $1`, [account.id])
    if (changed.length > 0) await this.deps.changed(account, changed)
  }

  private async syncInbox(client: ImapFlow): Promise<void> {
    const account = await this.current()
    await flushActions(this.deps, client, account)
    const inbox = await folderByRole(this.deps.db, account.id, "inbox")
    if (inbox === null) return this.syncAll(client)
    const result = await syncFolder(this.deps, client, account, inbox)
    if (result.changed) await this.deps.changed(account, [inbox.id])
    if (result.arrived.length > 0) await this.deps.arrived(account, result.arrived)
  }

  private async current(): Promise<Account> {
    const account = await accountById(this.deps.db, this.account.id)
    if (account === null) throw new Error("The mail account was removed")
    this.account = account
    return account
  }

  private async connected(): Promise<ImapFlow> {
    if (this.client?.usable === true) return this.client
    this.connecting ??= this.connect().finally(() => {
      this.connecting = null
    })
    return this.connecting
  }

  private async connect(): Promise<ImapFlow> {
    const account = await this.current()
    let client: ImapFlow
    try {
      const auth = await loadAuth(this.deps.secrets, account)
      client = await openImap(this.deps.dialer, account.imap, auth, { id: account.id })
    } catch (error) {
      const failure =
        error instanceof MissingCredentials
          ? new ConnectError("auth_failed", "imap", error.message)
          : classify("imap", error)
      await this.setState(failure.code, failure.message)
      if (!PERMANENT.has(failure.code)) this.scheduleReconnect()
      throw failure
    }
    this.attempt = 0
    clearTimeout(this.reconnectTimer ?? undefined)
    this.reconnectTimer = null
    client.on("exists", (event: { path?: string }) => {
      if (event.path?.toUpperCase() === "INBOX") this.requestInboxSync()
    })
    client.on("expunge", (event: { path?: string }) => {
      if (event.path?.toUpperCase() === "INBOX") this.requestInboxSync()
    })
    client.on("flags", (event: { path?: string }) => {
      if (event.path?.toUpperCase() === "INBOX") this.requestInboxSync()
    })
    client.on("close", () => {
      if (this.client === client) this.client = null
      if (!this.stopped) {
        this.deps.log.info("Mail connection closed; reconnecting", { accountId: account.id })
        this.scheduleReconnect()
      }
    })
    this.client = client
    if (account.state !== "ok") await this.setState("ok", null)
    return client
  }

  private async setState(state: Account["state"], error: string | null): Promise<void> {
    if (this.account.state === state && this.account.lastError === error) return
    await setAccountState(this.deps.db, this.account.id, state, error)
    this.account = { ...this.account, state, lastError: error }
    await this.deps.accountChanged(this.account)
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer !== null) return
    const { reconnectInitialMs, reconnectMaxMs } = this.deps.timings
    const delay =
      Math.min(reconnectMaxMs, reconnectInitialMs * 2 ** this.attempt) * (0.5 + Math.random() / 2)
    this.attempt = Math.min(this.attempt + 1, 30)
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      // A full pass: mail that arrived while disconnected was never announced.
      void this.run((client) => this.syncAll(client)).catch(() => {})
    }, delay)
  }

  /** Back to the inbox, so IDLE watches it; mail that arrived meanwhile is synced. */
  private async backToInbox(): Promise<void> {
    const client = this.client
    if (client === null || !client.usable || this.stopped) return
    try {
      const box = client.mailbox as MailboxObject | false
      if (box !== false && box.path.toUpperCase() === "INBOX") return
      const opened = await client.mailboxOpen("INBOX")
      const inbox = await folderByRole(this.deps.db, this.account.id, "inbox")
      if (inbox !== null && opened.uidNext - 1 > inbox.topUid) this.requestInboxSync()
    } catch {
      // The close handler reconnects.
    }
  }

  async stop(): Promise<void> {
    this.stopped = true
    clearTimeout(this.reconnectTimer ?? undefined)
    clearTimeout(this.inboxTimer ?? undefined)
    this.reconnectTimer = null
    this.inboxTimer = null
    // Work already running finishes briefly; then the connection closes under whatever is left.
    await Promise.race([this.chain, Bun.sleep(2000)])
    const client = this.client
    this.client = null
    if (client !== null) {
      await Promise.race([client.logout().catch(() => {}), Bun.sleep(1000)])
      client.close()
    }
    await Promise.race([this.chain, Bun.sleep(2000)])
  }

  /** Syncs every folder soon, without waiting for it. */
  requestSyncAll(): void {
    void this.run((client) => this.syncAll(client)).catch(() => {})
  }
}

/** Sessions by account id. */
export class Sessions {
  private readonly sessions = new Map<string, AccountSession>()

  constructor(private readonly deps: SessionDeps) {}

  of(account: Account): AccountSession {
    let session = this.sessions.get(account.id)
    if (session === undefined) {
      session = new AccountSession(this.deps, account)
      this.sessions.set(account.id, session)
    }
    return session
  }

  async stop(accountId: string): Promise<void> {
    const session = this.sessions.get(accountId)
    this.sessions.delete(accountId)
    await session?.stop()
  }

  async stopAll(): Promise<void> {
    const all = [...this.sessions.values()]
    this.sessions.clear()
    await Promise.all(all.map((session) => session.stop()))
  }
}
