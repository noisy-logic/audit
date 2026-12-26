/**
 * People's own GitHub accounts. A person's user token (8 hours, with a refresh token) is sealed
 * for them alone (`host.secrets.forUser`), so it is not handed out while they are deactivated and
 * is deleted with them.
 *
 * GitHub's refresh tokens are single use, so two refreshes at once would lock the person out. In
 * this process one refresh per person and app runs and the others wait for it; across servers, a
 * short lease on the account row, taken and committed before GitHub is asked, lets one server
 * refresh while the others read the result. No transaction stays open across a request to GitHub,
 * so waiting refreshes hold no database connection. New tokens are stored only while the lease is
 * still held and `token_version` is the one read at the start: a reconnect in between (which
 * waits for the lease too) is never overwritten with the old account's tokens.
 *
 * A second sealed copy, under the component's own secrets, exists only to revoke the grant at
 * GitHub once the person is deactivated or deleted (when their own copy can no longer be read);
 * it is deleted then, and on disconnect.
 */
import type { ServerHost } from "@audit/component-sdk/server"
import { randomUUID } from "node:crypto"
import type { App, Apps } from "./apps.ts"
import { type Credential, endpoints, GitHubError } from "./client.ts"
import type { GitHubTimings } from "./options.ts"
import type { Policy } from "./policy.ts"

export interface Tokens {
  readonly access: string
  readonly refresh: string | null
  /** Epoch milliseconds; `null` for a token that does not expire. */
  readonly expiresAt: number | null
  readonly refreshExpiresAt: number | null
}

export interface Account {
  readonly userId: string
  readonly app: string
  readonly githubId: number
  readonly login: string
  readonly connectedAt: Date
}

interface Row {
  readonly user_id: string
  readonly app: string
  readonly github_id: string
  readonly login: string
  readonly connected_at: Date
}

const accountOf = (row: Row): Account => ({
  userId: row.user_id,
  app: row.app,
  githubId: Number(row.github_id),
  login: row.login,
  connectedAt: row.connected_at,
})

/** How long a refresh may hold the account; another server takes over after it. */
const LEASE_SECONDS = 30
/** How often a server waiting for another one's refresh looks at the tokens again. */
const LEASE_POLL_MS = 200

const tokenName = (app: string) => `token.${app}`
const copyName = (app: string, userId: string) => `revoke.${app}.${userId}`

/** GitHub's token endpoint answers 200 with an `error` field when it refuses. */
interface TokenReply {
  readonly access_token?: string
  readonly expires_in?: number
  readonly refresh_token?: string
  readonly refresh_token_expires_in?: number
  readonly error?: string
}

export class AccountTaken extends Error {}

export class Accounts {
  /** Refreshes running in this process, by person and app. */
  private readonly refreshing = new Map<string, Promise<Tokens | null>>()

  constructor(
    private readonly host: ServerHost,
    private readonly apps: Apps,
    private readonly policy: Policy,
    private readonly timings: GitHubTimings,
    private readonly now: () => number,
    /** Called when what a person may see changed: their caches are dropped. */
    private readonly changed: (userId: string) => Promise<void>,
  ) {}

  async of(userId: string): Promise<ReadonlyArray<Account>> {
    return (
      await this.host.db.query<Row>(
        "select * from accounts where user_id = $1 order by connected_at",
        [userId],
      )
    ).map(accountOf)
  }

  async get(userId: string, app: string): Promise<Account | null> {
    const [row] = await this.host.db.query<Row>(
      "select * from accounts where user_id = $1 and app = $2",
      [userId, app],
    )
    return row === undefined ? null : accountOf(row)
  }

  async byGitHubId(app: string, githubId: number): Promise<Account | null> {
    const [row] = await this.host.db.query<Row>(
      "select * from accounts where app = $1 and github_id = $2",
      [app, githubId],
    )
    return row === undefined ? null : accountOf(row)
  }

  private async read(userId: string, app: string): Promise<Tokens | null> {
    const sealed = await this.host.secrets.forUser(userId).get(tokenName(app))
    return sealed === null ? null : (JSON.parse(sealed) as Tokens)
  }

  private async store(userId: string, app: string, tokens: Tokens) {
    const sealed = JSON.stringify(tokens)
    await this.host.secrets.forUser(userId).set(tokenName(app), sealed)
    await this.host.secrets.set(copyName(app, userId), sealed)
  }

  private fresh(tokens: Tokens) {
    return tokens.expiresAt === null || tokens.expiresAt - this.timings.tokenSkewMs > this.now()
  }

  private tokensOf(reply: TokenReply): Tokens | null {
    if (typeof reply.access_token !== "string" || reply.access_token === "") return null
    const at = this.now()
    return {
      access: reply.access_token,
      refresh: reply.refresh_token ?? null,
      expiresAt: reply.expires_in === undefined ? null : at + reply.expires_in * 1000,
      refreshExpiresAt:
        reply.refresh_token_expires_in === undefined
          ? null
          : at + reply.refresh_token_expires_in * 1000,
    }
  }

  /**
   * The person's token for `app`, refreshed when it is about to expire; `null` when they have
   * not connected, are deactivated, may no longer connect (the workspace's setting, their role, the
   * app's host), or GitHub no longer accepts their grant.
   */
  async credential(userId: string, app: App, signal?: AbortSignal): Promise<Credential | null> {
    const account = await this.get(userId, app.id)
    if (account === null || !this.policy.hosts.has(app.host)) return null
    const person = await this.host.people.get(userId)
    if (person === null || !(await this.policy.mayConnect(person))) return null
    const bucket = `user:${app.id}:${account.githubId}`
    const tokens = await this.read(userId, app.id)
    if (tokens === null) return null
    if (this.fresh(tokens)) return { kind: "bearer", token: tokens.access, bucket }
    const renewed = await this.refresh(userId, app)
    if (signal?.aborted === true) throw signal.reason
    return renewed === null ? null : { kind: "bearer", token: renewed.access, bucket }
  }

  /**
   * The person's renewed tokens, from the one refresh of this process. It runs to its end (within
   * the request time limit) whoever asked first, since its result is everyone's.
   */
  private refresh(userId: string, app: App): Promise<Tokens | null> {
    const key = `${userId}\u0000${app.id}`
    let running = this.refreshing.get(key)
    if (running === undefined) {
      running = this.refreshUnderLease(userId, app).finally(() => this.refreshing.delete(key))
      this.refreshing.set(key, running)
    }
    return running
  }

  /**
   * Takes the account's lease, committed at once; while another server holds it, waits for that
   * server's tokens. `null` when the account is gone.
   */
  private async lease(
    userId: string,
    app: string,
    lease: string,
    stopWaiting: (() => Promise<Tokens | null>) | null,
  ): Promise<{ readonly version: number } | { readonly tokens: Tokens | null }> {
    const deadline = Date.now() + LEASE_SECONDS * 1000
    for (;;) {
      const [taken] = await this.host.db.query<{ token_version: number }>(
        `update accounts set lease = $3, lease_until = now() + make_interval(secs => ${LEASE_SECONDS})
         where user_id = $1 and app = $2 and (lease_until is null or lease_until < now())
         returning token_version`,
        [userId, app, lease],
      )
      if (taken !== undefined) return { version: taken.token_version }
      if ((await this.get(userId, app)) === null) return { tokens: null }
      const done = stopWaiting === null ? null : await stopWaiting()
      if (done !== null) return { tokens: done }
      if (Date.now() > deadline) throw new Error("Another server keeps the GitHub account busy")
      await Bun.sleep(LEASE_POLL_MS)
    }
  }

  private async release(userId: string, app: string, lease: string) {
    await this.host.db.query(
      "update accounts set lease = null, lease_until = null where user_id = $1 and app = $2 and lease = $3",
      [userId, app, lease],
    )
  }

  /**
   * Bumps `token_version` if it is still `version` and the lease still ours with time to spare,
   * then stores `tokens`; `false` when someone else changed the account meanwhile.
   */
  private async storeIfUnchanged(
    userId: string,
    app: string,
    lease: string,
    version: number,
    tokens: Tokens,
  ): Promise<boolean> {
    const [won] = await this.host.db.query(
      `update accounts set token_version = token_version + 1
       where user_id = $1 and app = $2 and lease = $3 and token_version = $4
         and lease_until > now() + interval '5 seconds'
       returning 1`,
      [userId, app, lease, version],
    )
    if (won === undefined) return false
    await this.store(userId, app, tokens)
    return true
  }

  private async refreshUnderLease(userId: string, app: App): Promise<Tokens | null> {
    const lease = randomUUID()
    const fresh = async () => {
      const tokens = await this.read(userId, app.id)
      return tokens !== null && this.fresh(tokens) ? tokens : null
    }
    const held = await this.lease(userId, app.id, lease, fresh)
    if ("tokens" in held) return held.tokens
    let outcome: Tokens | "gone" | null
    try {
      outcome = await this.renew(userId, app, lease, held.version)
    } finally {
      await this.release(userId, app.id, lease)
    }
    if (outcome !== "gone") return outcome
    await this.drop(userId, app.id)
    return null
  }

  /** Asks GitHub for new tokens with the refresh token, holding the lease. */
  private async renew(
    userId: string,
    app: App,
    lease: string,
    version: number,
  ): Promise<Tokens | "gone" | null> {
    // Whoever held the lease before may have refreshed already.
    const tokens = await this.read(userId, app.id)
    if (tokens === null) return null
    if (this.fresh(tokens)) return tokens
    if (
      tokens.refresh === null ||
      (tokens.refreshExpiresAt !== null && tokens.refreshExpiresAt <= this.now())
    ) {
      return "gone"
    }
    const renewed = await this.exchange(app, tokens.refresh)
    if (renewed === null || renewed === "gone") return renewed
    if (await this.storeIfUnchanged(userId, app.id, lease, version, renewed)) return renewed
    // Reconnected or disconnected meanwhile: what is stored now wins.
    const now = await this.read(userId, app.id)
    return now !== null && this.fresh(now) ? now : null
  }

  /**
   * New tokens for a refresh token; `gone` when GitHub no longer knows the grant, `null` when the
   * app's secret is missing. Throws when GitHub cannot answer.
   */
  private async exchange(app: App, refresh: string): Promise<Tokens | "gone" | null> {
    const secret = await this.apps.secret(app.id, "client_secret")
    if (secret === null) return null
    const reply = await this.apps.client.request(
      `${endpoints(app.host).web}/login/oauth/access_token`,
      {
        credential: null,
        method: "POST",
        form: {
          client_id: app.clientId,
          client_secret: secret,
          grant_type: "refresh_token",
          refresh_token: refresh,
        },
      },
    )
    const answer = (reply.body ?? {}) as TokenReply
    const renewed = reply.status === 200 ? this.tokensOf(answer) : null
    if (renewed !== null) return renewed
    // GitHub no longer knows the grant: the person connects again.
    if (answer.error === "bad_refresh_token" || answer.error === "unauthorized_client")
      return "gone"
    throw new GitHubError(
      reply.status,
      `Refreshing a token failed: ${answer.error ?? reply.status}`,
    )
  }

  /** Trades the code from GitHub's redirect for the person's tokens and links their account. */
  async connect(
    userId: string,
    app: App,
    code: string,
    verifier: string | null,
    redirectUri: string,
  ): Promise<{ readonly account: Account; readonly credential: Credential }> {
    const secret = await this.apps.secret(app.id, "client_secret")
    if (secret === null) throw new Error("The app's client secret is missing")
    const reply = await this.apps.client.request(
      `${endpoints(app.host).web}/login/oauth/access_token`,
      {
        credential: null,
        method: "POST",
        form: {
          client_id: app.clientId,
          client_secret: secret,
          code,
          redirect_uri: redirectUri,
          ...(verifier === null ? {} : { code_verifier: verifier }),
        },
      },
    )
    const tokens = reply.status === 200 ? this.tokensOf((reply.body ?? {}) as TokenReply) : null
    if (tokens === null)
      throw new GitHubError(reply.status, "GitHub did not give a token for that code")
    const user = await this.apps.client.request(`${endpoints(app.host).api}/user`, {
      credential: { kind: "bearer", token: tokens.access, bucket: `user:${app.id}:new` },
    })
    const body = user.body as { id?: number; login?: string } | null
    if (user.status !== 200 || typeof body?.id !== "number" || typeof body.login !== "string") {
      throw new GitHubError(user.status, "GitHub did not say who the token belongs to")
    }
    const other = await this.byGitHubId(app.id, body.id)
    if (other !== null && other.userId !== userId) {
      await this.revokeGrant(app, tokens)
      throw new AccountTaken(`The GitHub account ${body.login} is linked to another person`)
    }
    // Linked before: a refresh running now finishes first, and cannot store over these tokens.
    const before = await this.get(userId, app.id)
    const lease = randomUUID()
    const held = before === null ? null : await this.lease(userId, app.id, lease, null)
    let previous: Tokens | null
    let row: Row | undefined
    try {
      previous = await this.read(userId, app.id)
      await this.store(userId, app.id, tokens)
      ;[row] = await this.host.db.query<Row>(
        `insert into accounts (user_id, app, github_id, login) values ($1, $2, $3, $4)
         on conflict (user_id, app) do update set github_id = excluded.github_id, login = excluded.login,
           connected_at = now(), token_version = accounts.token_version + 1
         returning *`,
        [userId, app.id, body.id, body.login],
      )
    } finally {
      if (held !== null) await this.release(userId, app.id, lease)
    }
    // Another GitHub account than before: its grant goes, and it sees other repositories.
    if (before !== null && before.githubId !== body.id && previous !== null)
      await this.revokeGrant(app, previous)
    if (previous !== null) await this.changed(userId)
    return {
      account: accountOf(row!),
      credential: { kind: "bearer", token: tokens.access, bucket: `user:${app.id}:${body.id}` },
    }
  }

  /**
   * Revokes the grant at GitHub and forgets the account here. When GitHub cannot be reached, the
   * component's copy stays until a later sync revokes it.
   */
  async disconnect(userId: string, app: App): Promise<void> {
    const tokens = (await this.read(userId, app.id)) ?? (await this.copy(userId, app.id))
    await this.revokeOrKeep(userId, app, tokens)
  }

  private async revokeOrKeep(userId: string, app: App, tokens: Tokens | null) {
    const revoked = tokens === null || (await this.revokeGrant(app, tokens))
    await this.drop(userId, app.id, !revoked)
    if (!revoked)
      await this.host.db.query(
        "insert into revocations (app, user_id) values ($1, $2) on conflict do nothing",
        [app.id, userId],
      )
  }

  /** Grants whose revocation failed, tried again with the component's copy (the sync job). */
  async retryRevocations(): Promise<void> {
    const due = await this.host.db.query<{ app: string; user_id: string }>(
      "select app, user_id from revocations",
    )
    for (const row of due) {
      const app = await this.apps.get(row.app)
      const tokens = await this.copy(row.user_id, row.app)
      if (app !== null && tokens !== null && !(await this.revokeGrant(app, tokens))) continue
      await this.host.secrets.delete(copyName(row.app, row.user_id))
      await this.host.db.query("delete from revocations where app = $1 and user_id = $2", [
        row.app,
        row.user_id,
      ])
    }
  }

  /** The person revoked the app on GitHub: their tokens are dead already. */
  async forgetRevoked(userId: string, app: string): Promise<void> {
    await this.drop(userId, app)
  }

  private async copy(userId: string, app: string): Promise<Tokens | null> {
    const sealed = await this.host.secrets.get(copyName(app, userId))
    return sealed === null ? null : (JSON.parse(sealed) as Tokens)
  }

  /**
   * `DELETE /applications/{client_id}/grant`: every token of the grant stops working. GitHub wants
   * a valid token there, so an expired one is renewed first. `false` when it could not be done.
   */
  private async revokeGrant(app: App, tokens: Tokens): Promise<boolean> {
    const secret = await this.apps.secret(app.id, "client_secret")
    if (secret === null) return true
    try {
      let access = tokens.access
      if (tokens.expiresAt !== null && tokens.expiresAt <= this.now() && tokens.refresh !== null) {
        const renewed = await this.exchange(app, tokens.refresh)
        // GitHub no longer knows the grant: nothing is left to revoke.
        if (renewed === "gone") return true
        if (renewed !== null) access = renewed.access
      }
      const reply = await this.apps.client.request(
        `${endpoints(app.host).api}/applications/${app.clientId}/grant`,
        {
          credential: {
            kind: "basic",
            user: app.clientId,
            password: secret,
            bucket: `app:${app.id}:oauth`,
          },
          method: "DELETE",
          json: { access_token: access },
        },
      )
      if (reply.status === 204 || reply.status === 404 || reply.status === 422) return true
      this.host.log.warn("Revoking a GitHub grant failed", { status: reply.status })
    } catch (error) {
      this.host.log.warn("Revoking a GitHub grant failed", { error: String(error) })
    }
    return false
  }

  private async drop(userId: string, app: string, keepCopy = false) {
    await this.host.secrets.forUser(userId).delete(tokenName(app))
    if (!keepCopy) await this.host.secrets.delete(copyName(app, userId))
    await this.host.db.query("delete from accounts where user_id = $1 and app = $2", [userId, app])
    await this.host.db.query("delete from visibility where user_id = $1", [userId])
    await this.changed(userId)
  }

  /**
   * For a person who is no longer an active member (deactivated or deleted): revokes their
   * grants at GitHub with the component's copy and forgets them. A person reactivated later
   * connects again.
   */
  async revokeInactive(userId: string): Promise<void> {
    if ((await this.host.people.get(userId)) !== null) return
    for (const app of await this.apps.list()) {
      const tokens = await this.copy(userId, app.id)
      const linked = await this.get(userId, app.id)
      if (tokens === null && linked === null) continue
      await this.revokeOrKeep(userId, app, tokens)
    }
    await this.host.db.query("delete from visibility where user_id = $1", [userId])
  }
}
