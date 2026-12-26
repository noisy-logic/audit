/**
 * One IMAP connection per account. Work on it runs one task at a time, each folder's sync its own
 * task so a person's request is never stuck behind a whole first sync. Tasks are bounded three
 * ways: at most `concurrentOperations` run across all accounts and `operationsPerUser` for one
 * person; a task waiting longer than its wait limit gives up (`Busy`); a task running past
 * `operationMs` gets its connection closed, which ends it and frees its slot.
 *
 * Between tasks the connection sits in the inbox, where imapflow IDLEs; new mail there triggers
 * an inbox sync. A dropped connection reconnects with exponential backoff and jitter; a refused
 * password, certificate or host stops retrying, and the scheduled sync tries again slowly.
 */
import type { ComponentSecrets } from "@audit/component-sdk/server"
import type { ImapFlow, MailboxObject } from "imapflow"
import { loadAuth, MissingCredentials } from "../accounts/auth.ts"
import { classify, ConnectError, type Dialer, openImap } from "../accounts/connect.ts"
import { flushActions, type Refusal } from "../actions.ts"
import { HttpError } from "../http/respond.ts"
import type { MailTimings } from "../options.ts"
import { type Account, accountById, setAccountState } from "../store/accounts.ts"
import { type Folder, folderByRole } from "../store/folders.ts"
import { type NewMessage, type SyncDeps, syncFolder, syncFolderList } from "./sync.ts"

/** The task waited longer than it may for its turn; routes answer 503. */
export class Busy extends HttpError {
  constructor(message: string) {
    super(503, "busy", message)
  }
}

/** The account no longer exists or its session was stopped. */
export class SessionClosed extends Error {}

/** Concurrent tasks: a global limit and a limit per person, waiting in order. */
export class Slots {
  private active = 0
  private readonly perUser = new Map<string, number>()
  private readonly waiting: Array<{ readonly userId: string; readonly start: () => void }> = []

  constructor(
    private readonly total: number,
    private readonly userLimit: number,
  ) {}

  private fits(userId: string): boolean {
    return this.active < this.total && (this.perUser.get(userId) ?? 0) < this.userLimit
  }

  private take(userId: string): void {
    this.active++
    this.perUser.set(userId, (this.perUser.get(userId) ?? 0) + 1)
  }

  private give(userId: string): void {
    this.active--
    const left = (this.perUser.get(userId) ?? 1) - 1
    if (left === 0) this.perUser.delete(userId)
    else this.perUser.set(userId, left)
    const next = this.waiting.findIndex((entry) => this.fits(entry.userId))
    if (next !== -1) this.waiting.splice(next, 1)[0]!.start()
  }

  /** A slot for `userId`, or `Busy` after `waitMs`; the returned function frees it. */
  async acquire(userId: string, waitMs: number): Promise<() => void> {
    if (this.fits(userId)) {
      this.take(userId)
    } else {
      const { promise, resolve, reject } = Promise.withResolvers<void>()
      const entry = {
        userId,
        start: () => {
          clearTimeout(timer)
          this.take(userId)
          resolve()
        },
      }
      const timer = setTimeout(() => {
        this.waiting.splice(this.waiting.indexOf(entry), 1)
        reject(new Busy("The mail server is busy for this account; try again"))
      }, waitMs)
      this.waiting.push(entry)
      await promise
    }
    let freed = false
    return () => {
      if (freed) return
      freed = true
      this.give(userId)
    }
  }
}

export interface SessionDeps extends SyncDeps {
  readonly dialer: Dialer
  readonly secrets: ComponentSecrets
  readonly timings: MailTimings
  readonly slots: Slots
  /** Folders whose contents changed; publishes to the person's tabs. */
  readonly changed: (account: Account, folderIds: ReadonlyArray<string>) => Promise<void>
  /** The server refused an action of the person's; its local side was undone. */
  readonly refused: (account: Account, refusal: Refusal) => Promise<void>
  /** Unread mail arrived in the inbox. */
  readonly arrived: (account: Account, messages: ReadonlyArray<NewMessage>) => Promise<void>
  readonly accountChanged: (account: Account) => Promise<void>
}

/** Errors that retrying soon will not fix: the person has to change the account. */
export const PERMANENT = new Set(["auth_failed", "tls_failed", "host_not_allowed"])

export interface TaskOptions {
  /**
   * How long the caller waits for the task's answer, its turn and the connection included,
   * before it gets `Busy`. The task itself still runs to its end (bounded by `operationMs`).
   * Without it, the caller waits as long as the task takes.
   */
  readonly waitMs?: number
}

const ORDER = ["inbox", "sent", "drafts", "archive", "trash", "junk"]

const rank = (role: string | null): number => {
  const index = ORDER.indexOf(role ?? "")
  return index === -1 ? ORDER.length : index
}

export class AccountSession {
  private client: ImapFlow | null = null
  private connecting: Promise<ImapFlow> | null = null
  private chain: Promise<unknown> = Promise.resolve()
  private stopped = false
  private attempt = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private inboxTimer: ReturnType<typeof setTimeout> | null = null
  private inboxQueued = false
  private fullSyncQueued = false
  /** Work that must end when the session stops, such as open downloads. */
  private readonly onStop = new Set<() => void>()

  constructor(
    private readonly deps: SessionDeps,
    private account: Account,
  ) {}

  get accountId(): string {
    return this.account.id
  }

  get closed(): boolean {
    return this.stopped
  }

  /** Connects, syncs everything, and stays connected in the inbox. */
  start(): void {
    this.requestSyncAll()
  }

  /** Runs `task` with a connected client; see the module comment for its limits. */
  run<T>(task: (client: ImapFlow) => Promise<T>, options: TaskOptions = {}): Promise<T> {
    return this.runHeld(
      async (client) => ({ value: await task(client), hold: Promise.resolve() }),
      options,
    )
  }

  /**
   * Like `run`, but the connection stays with the task until `hold` settles (a streaming
   * download). `hold` is bounded by the caller; stopping the session ends it through `onStop`.
   */
  runHeld<T>(
    task: (client: ImapFlow) => Promise<{ readonly value: T; readonly hold: Promise<void> }>,
    options: TaskOptions = {},
  ): Promise<T> {
    const { promise: value, resolve, reject } = Promise.withResolvers<T>()
    const waitMs = options.waitMs ?? this.deps.timings.operationMs
    const deadline = Date.now() + waitMs
    // A request answers busy before the host's own route limit, whatever the task is doing.
    const answerTimer =
      options.waitMs === undefined
        ? undefined
        : setTimeout(
            () => reject(new Busy("The mail server is busy for this account; try again")),
            options.waitMs,
          )
    const slot = this.chain.then(async () => {
      let free: (() => void) | null = null
      try {
        if (this.stopped) throw new SessionClosed("The mail connection is closed")
        const remaining = deadline - Date.now()
        if (remaining <= 0) throw new Busy("The mail server is busy for this account; try again")
        free = await this.deps.slots.acquire(this.account.userId, remaining)
        const client = await this.connected()
        const timer = setTimeout(() => {
          this.deps.log.warn("A mail operation ran too long; closing its connection", {
            accountId: this.account.id,
          })
          client.close()
        }, this.deps.timings.operationMs)
        let hold: Promise<void>
        try {
          const result = await task(client)
          hold = result.hold
          resolve(result.value)
        } finally {
          clearTimeout(timer)
        }
        await hold.catch(() => {})
        await this.backToInbox()
      } catch (error) {
        reject(error)
      } finally {
        clearTimeout(answerTimer)
        free?.()
      }
    })
    this.chain = slot
    return value
  }

  /** Registers work to end when the session stops; returns its removal. */
  whenStopped(end: () => void): () => void {
    this.onStop.add(end)
    return () => this.onStop.delete(end)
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
      await this.flush(client, await this.current())
    })
  }

  /**
   * Sends pending actions and syncs the folders they touched in the same task, whichever task
   * sends them: a message moved on a server that does not report new UIDs waits in its new
   * folder, without a UID, until a pass over that folder finds it. Returns the folders synced.
   */
  private async flush(client: ImapFlow, account: Account): Promise<ReadonlySet<string>> {
    const synced = new Set<string>()
    const changed = new Set<string>()
    // An action can wait for the sync of the folder a move went to (a new UID to find), so
    // a few rounds of sending and syncing run while that makes progress.
    for (let round = 0; round < 3; round++) {
      const touched = await flushActions(this.deps, client, account, (refusal) =>
        this.deps.refused(account, refusal),
      )
      // Nothing was sent and nothing waits: no folder to sync.
      if (touched.length === 0) break
      const folders = await syncFolderList(this.deps, client, account)
      for (const folder of folders.filter(
        (entry) => touched.includes(entry.id) && entry.selectable,
      )) {
        const result = await syncFolder(this.deps, client, account, folder)
        synced.add(folder.id)
        if (result.changed) changed.add(folder.id)
        if (result.arrived.length > 0) await this.deps.arrived(account, result.arrived)
      }
      const [left] = await this.deps.db.query<{ count: string | number }>(
        `select count(*) as count from pending_actions where account_id = $1`,
        [account.id],
      )
      if (Number(left?.count ?? 0) === 0) break
    }
    if (changed.size > 0) await this.deps.changed(account, [...changed])
    return synced
  }

  /**
   * Every folder: pending actions and the folder list first, then each folder as its own task,
   * so other work for the account gets turns in between. Resolves when all are done.
   */
  async syncAll(): Promise<void> {
    if (this.fullSyncQueued) return
    this.fullSyncQueued = true
    let folders: Array<Folder>
    let account: Account
    try {
      ;[account, folders] = await this.run(async (client) => {
        const current = await this.current()
        await flushActions(this.deps, client, current, (refusal) =>
          this.deps.refused(current, refusal),
        )
        // A working connection settles a state left by an earlier failure.
        if (current.state !== "ok") await this.setState("ok", null)
        return [current, await syncFolderList(this.deps, client, current)] as const
      })
    } finally {
      this.fullSyncQueued = false
    }
    const changed: Array<string> = []
    for (const folder of folders
      .filter((entry) => entry.selectable)
      .toSorted((a, b) => rank(a.role) - rank(b.role))) {
      try {
        const result = await this.run((client) => syncFolder(this.deps, client, account, folder))
        if (result.changed) changed.push(folder.id)
        if (result.arrived.length > 0) await this.deps.arrived(account, result.arrived)
      } catch (error) {
        if (this.stopped || this.client === null) throw error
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

  /** Syncs every folder soon, without waiting for it. */
  requestSyncAll(): void {
    void this.syncAll().catch(() => {})
  }

  private async syncInbox(client: ImapFlow): Promise<void> {
    const account = await this.current()
    const synced = await this.flush(client, account)
    const inbox = await folderByRole(this.deps.db, account.id, "inbox")
    if (inbox === null) {
      this.requestSyncAll()
      return
    }
    if (synced.has(inbox.id)) return
    const result = await syncFolder(this.deps, client, account, inbox)
    if (result.changed) await this.deps.changed(account, [inbox.id])
    if (result.arrived.length > 0) await this.deps.arrived(account, result.arrived)
  }

  private async current(): Promise<Account> {
    const account = await accountById(this.deps.db, this.account.id)
    if (account === null) {
      // Removed: nothing reconnects for it again.
      this.stopped = true
      throw new SessionClosed("The mail account was removed")
    }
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
      client = await openImap(this.deps.dialer, account.imap, auth, {
        id: account.id,
        deadlineMs: this.deps.timings.connectMs,
      })
    } catch (error) {
      const failure =
        error instanceof MissingCredentials
          ? new ConnectError("auth_failed", "imap", error.message)
          : classify("imap", error)
      if (this.stopped) throw new SessionClosed("The mail connection is closed")
      await this.setState(failure.code, failure.message)
      if (!PERMANENT.has(failure.code)) this.scheduleReconnect()
      throw failure
    }
    // Stopped while connecting: the new connection must not outlive the session.
    if (this.stopped) {
      client.close()
      throw new SessionClosed("The mail connection is closed")
    }
    this.attempt = 0
    clearTimeout(this.reconnectTimer ?? undefined)
    this.reconnectTimer = null
    const onInbox = (event: { path?: string }) => {
      if (event.path?.toUpperCase() === "INBOX") this.requestInboxSync()
    }
    client.on("exists", onInbox)
    client.on("expunge", onInbox)
    client.on("flags", onInbox)
    client.on("close", () => {
      if (this.client === client) this.client = null
      if (!this.stopped) {
        this.deps.log.info("Mail connection closed; reconnecting", { accountId: account.id })
        this.scheduleReconnect()
      }
    })
    this.client = client
    if (account.state !== "ok") await this.setState("ok", null)
    // Without UIDPLUS a delete can only mark messages; the person is told so.
    const expunges = client.capabilities.has("UIDPLUS")
    if (account.expunges !== expunges) {
      await this.deps.db.query(`update accounts set expunges = $2 where id = $1`, [
        account.id,
        expunges,
      ])
      this.account = { ...this.account, expunges }
      await this.deps.accountChanged(this.account)
    }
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
      this.requestSyncAll()
    }, delay)
  }

  /** Back to the inbox, so IDLE watches it; mail that arrived meanwhile is synced. */
  private async backToInbox(): Promise<void> {
    const client = this.client
    if (client === null || !client.usable || this.stopped) return
    // A server that answers too slowly loses the connection; the close handler reconnects.
    const timer = setTimeout(() => client.close(), this.deps.timings.connectMs)
    try {
      const box = client.mailbox as MailboxObject | false
      if (box !== false && box.path.toUpperCase() === "INBOX") return
      const opened = await client.mailboxOpen("INBOX")
      const inbox = await folderByRole(this.deps.db, this.account.id, "inbox")
      if (inbox !== null && opened.uidNext - 1 > inbox.topUid) this.requestInboxSync()
    } catch {
      // The close handler reconnects.
    } finally {
      clearTimeout(timer)
    }
  }

  async stop(): Promise<void> {
    this.stopped = true
    clearTimeout(this.reconnectTimer ?? undefined)
    clearTimeout(this.inboxTimer ?? undefined)
    this.reconnectTimer = null
    this.inboxTimer = null
    for (const end of this.onStop) end()
    this.onStop.clear()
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
}

/** Sessions by account id. After `stopAll`, every session it hands out is already closed. */
export class Sessions {
  private readonly sessions = new Map<string, AccountSession>()
  private closed = false

  constructor(private readonly deps: SessionDeps) {}

  of(account: Account): AccountSession {
    let session = this.sessions.get(account.id)
    if (session === undefined || session.closed) {
      session = new AccountSession(this.deps, account)
      if (this.closed) void session.stop()
      else this.sessions.set(account.id, session)
    }
    return session
  }

  async stop(accountId: string): Promise<void> {
    const session = this.sessions.get(accountId)
    this.sessions.delete(accountId)
    await session?.stop()
  }

  /** Stops the sessions of the accounts of `userId`. */
  async stopUser(userId: string, accountIds: ReadonlyArray<string>): Promise<void> {
    void userId
    await Promise.all(accountIds.map((id) => this.stop(id)))
  }

  async stopAll(): Promise<void> {
    this.closed = true
    const all = [...this.sessions.values()]
    this.sessions.clear()
    await Promise.all(all.map((session) => session.stop()))
  }
}
