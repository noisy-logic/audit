/**
 * People's own GitHub accounts. A person's user token (8 hours, with a refresh token) is sealed
 * for them alone (`host.secrets.forUser`), so it is not handed out while they are deactivated and
 * is deleted with them. A token is refreshed under the account row's lock: GitHub's refresh
 * tokens are single use, so two requests refreshing at once would lock each other out.
 *
 * A second sealed copy, under the component's own secrets, exists only to revoke the grant at
 * GitHub once the person is deactivated or deleted (when their own copy can no longer be read);
 * it is deleted then, and on disconnect.
 */
import type { ServerHost } from "@audit/component-sdk/server"
import type { App, Apps } from "./apps.ts"
import { type Credential, endpoints, GitHubError } from "./client.ts"
import type { GitHubTimings } from "./options.ts"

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
  constructor(
    private readonly host: ServerHost,
    private readonly apps: Apps,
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
   * not connected, are deactivated, or GitHub no longer accepts their grant.
   */
  async credential(userId: string, app: App, signal?: AbortSignal): Promise<Credential | null> {
    const account = await this.get(userId, app.id)
    if (account === null) return null
    const bucket = `user:${app.id}:${account.githubId}`
    const tokens = await this.read(userId, app.id)
    if (tokens === null) return null
    if (this.fresh(tokens)) return { kind: "bearer", token: tokens.access, bucket }
    const renewed = await this.refresh(userId, app, signal)
    return renewed === null ? null : { kind: "bearer", token: renewed.access, bucket }
  }

  private async refresh(userId: string, app: App, signal?: AbortSignal): Promise<Tokens | null> {
    const outcome = await this.host.db.transaction(async (tx): Promise<Tokens | "gone" | null> => {
      const [row] = await tx.query(
        "select 1 from accounts where user_id = $1 and app = $2 for update",
        [userId, app.id],
      )
      if (row === undefined) return null
      // Whoever held the lock before may have refreshed already.
      const tokens = await this.read(userId, app.id)
      if (tokens === null) return null
      if (this.fresh(tokens)) return tokens
      if (
        tokens.refresh === null ||
        (tokens.refreshExpiresAt !== null && tokens.refreshExpiresAt <= this.now())
      ) {
        return "gone"
      }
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
            refresh_token: tokens.refresh,
          },
          ...(signal === undefined ? {} : { signal }),
        },
      )
      const answer = (reply.body ?? {}) as TokenReply
      const renewed = reply.status === 200 ? this.tokensOf(answer) : null
      if (renewed === null) {
        if (answer.error === "bad_refresh_token" || answer.error === "unauthorized_client") {
          // GitHub no longer knows the grant: the person connects again.
          return "gone"
        }
        throw new GitHubError(
          reply.status,
          `Refreshing a token failed: ${answer.error ?? reply.status}`,
        )
      }
      await this.store(userId, app.id, renewed)
      await tx.query(
        "update accounts set token_version = token_version + 1 where user_id = $1 and app = $2",
        [userId, app.id],
      )
      return renewed
    })
    if (outcome !== "gone") return outcome
    // After the transaction: dropping waits for nothing it holds.
    await this.drop(userId, app.id)
    return null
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
    const previous = await this.read(userId, app.id)
    await this.store(userId, app.id, tokens)
    const [row] = await this.host.db.query<Row>(
      `insert into accounts (user_id, app, github_id, login) values ($1, $2, $3, $4)
       on conflict (user_id, app) do update set github_id = excluded.github_id, login = excluded.login,
         connected_at = now(), token_version = accounts.token_version + 1
       returning *`,
      [userId, app.id, body.id, body.login],
    )
    // A different GitHub account than before sees different repositories.
    if (previous !== null) await this.changed(userId)
    return {
      account: accountOf(row!),
      credential: { kind: "bearer", token: tokens.access, bucket: `user:${app.id}:${body.id}` },
    }
  }

  /** Revokes the grant at GitHub (best effort) and forgets the account here. */
  async disconnect(userId: string, app: App): Promise<void> {
    const tokens = (await this.read(userId, app.id)) ?? (await this.copy(userId, app.id))
    if (tokens !== null) await this.revokeGrant(app, tokens)
    await this.drop(userId, app.id)
  }

  /** The person revoked the app on GitHub: their tokens are dead already. */
  async forgetRevoked(userId: string, app: string): Promise<void> {
    await this.drop(userId, app)
  }

  private async copy(userId: string, app: string): Promise<Tokens | null> {
    const sealed = await this.host.secrets.get(copyName(app, userId))
    return sealed === null ? null : (JSON.parse(sealed) as Tokens)
  }

  /** `DELETE /applications/{client_id}/grant`: every token of the grant stops working. */
  private async revokeGrant(app: App, tokens: Tokens) {
    const secret = await this.apps.secret(app.id, "client_secret")
    if (secret === null) return
    try {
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
          json: { access_token: tokens.access },
        },
      )
      if (reply.status !== 204 && reply.status !== 404 && reply.status !== 422) {
        this.host.log.warn("Revoking a GitHub grant failed", { status: reply.status })
      }
    } catch (error) {
      this.host.log.warn("Revoking a GitHub grant failed", { error: String(error) })
    }
  }

  private async drop(userId: string, app: string) {
    await this.host.secrets.forUser(userId).delete(tokenName(app))
    await this.host.secrets.delete(copyName(app, userId))
    await this.host.db.query("delete from accounts where user_id = $1 and app = $2", [userId, app])
    await this.host.db.query("delete from user_repositories where user_id = $1 and app = $2", [
      userId,
      app,
    ])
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
      if (tokens !== null) await this.revokeGrant(app, tokens)
      await this.drop(userId, app.id)
    }
    await this.host.db.query("delete from visibility where user_id = $1", [userId])
  }
}
