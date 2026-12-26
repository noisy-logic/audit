/**
 * Registered GitHub Apps and their installations. An app's private key, client secret and webhook
 * secret are sealed in the host's secrets under `app.<id>.<name>`. Installation tokens (an hour
 * each) are kept in memory until a few minutes before they expire, one minting at a time per
 * installation.
 */
import type { ServerHost } from "@audit/component-sdk/server"
import { type Credential, endpoints, GitHubClient, GitHubError } from "./client.ts"
import { appJwt } from "./jwt.ts"
import type { GitHubTimings } from "./options.ts"
import type { Policy } from "./policy.ts"

export interface App {
  readonly id: string
  readonly host: string
  readonly appId: number
  readonly slug: string
  readonly clientId: string
  readonly ownerLogin: string
  readonly ownerType: string
  readonly htmlUrl: string
  readonly public: boolean
}

export interface Installation {
  readonly app: string
  readonly id: number
  readonly accountLogin: string
  readonly accountType: string
  readonly suspended: boolean
  readonly confirmed: boolean
}

export type AppSecret = "pem" | "client_secret" | "webhook_secret"

interface AppRow {
  readonly id: string
  readonly host: string
  readonly app_id: string
  readonly slug: string
  readonly client_id: string
  readonly owner_login: string
  readonly owner_type: string
  readonly html_url: string
  readonly public: boolean
}

const appOf = (row: AppRow): App => ({
  id: row.id,
  host: row.host,
  appId: Number(row.app_id),
  slug: row.slug,
  clientId: row.client_id,
  ownerLogin: row.owner_login,
  ownerType: row.owner_type,
  htmlUrl: row.html_url,
  public: row.public,
})

interface InstallationRow {
  readonly app: string
  readonly id: string
  readonly account_login: string
  readonly account_type: string
  readonly suspended: boolean
  readonly confirmed_at: Date | null
}

const installationOf = (row: InstallationRow): Installation => ({
  app: row.app,
  id: Number(row.id),
  accountLogin: row.account_login,
  accountType: row.account_type,
  suspended: row.suspended,
  confirmed: row.confirmed_at !== null,
})

export class Apps {
  private readonly tokens = new Map<
    string,
    { readonly token: string; readonly expiresAt: number }
  >()
  private readonly minting = new Map<string, Promise<string>>()

  constructor(
    private readonly host: ServerHost,
    readonly client: GitHubClient,
    private readonly policy: Policy,
    private readonly timings: GitHubTimings,
    private readonly now: () => number,
  ) {}

  /**
   * Whether an installation's token may be used now: its host is still configured and its
   * account still allowed. Settings tightened later apply to what was confirmed before.
   */
  async inUse(host: string, accountLogin: string): Promise<boolean> {
    return this.configured(host) && (await this.policy.ownerAllowed(accountLogin))
  }

  /** Whether the host is still configured: apps on one removed ask GitHub for nothing. */
  configured(host: string): boolean {
    return this.policy.hosts.has(host)
  }

  async list(): Promise<ReadonlyArray<App>> {
    return (await this.host.db.query<AppRow>("select * from apps order by created_at")).map(appOf)
  }

  async get(id: string): Promise<App | null> {
    if (!/^[0-9a-f-]{36}$/.test(id)) return null
    const [row] = await this.host.db.query<AppRow>("select * from apps where id = $1", [id])
    return row === undefined ? null : appOf(row)
  }

  async onHost(host: string): Promise<ReadonlyArray<App>> {
    return (
      await this.host.db.query<AppRow>("select * from apps where host = $1 order by created_at", [
        host,
      ])
    ).map(appOf)
  }

  secret(app: string, name: AppSecret): Promise<string | null> {
    return this.host.secrets.get(`app.${app}.${name}`)
  }

  async jwt(app: App): Promise<Credential> {
    const pem = await this.secret(app.id, "pem")
    if (pem === null) throw new Error(`The private key of app ${app.slug} is missing`)
    return { kind: "bearer", token: appJwt(app.clientId, pem, this.now()), bucket: `app:${app.id}` }
  }

  async installations(app?: string): Promise<ReadonlyArray<Installation>> {
    const rows = await this.host.db.query<InstallationRow>(
      app === undefined
        ? "select * from installations order by seen_at"
        : "select * from installations where app = $1 order by seen_at",
      app === undefined ? [] : [app],
    )
    return rows.map(installationOf)
  }

  async installation(app: string, id: number): Promise<Installation | null> {
    const [row] = await this.host.db.query<InstallationRow>(
      "select * from installations where app = $1 and id = $2",
      [app, id],
    )
    return row === undefined ? null : installationOf(row)
  }

  /** A token of a confirmed, running installation. */
  async installationCredential(
    app: App,
    installation: number,
    signal?: AbortSignal,
  ): Promise<Credential> {
    const key = `${app.id}:${installation}`
    const bucket = `installation:${key}`
    const kept = this.tokens.get(key)
    if (kept !== undefined && kept.expiresAt - this.timings.tokenSkewMs > this.now()) {
      return { kind: "bearer", token: kept.token, bucket }
    }
    let minting = this.minting.get(key)
    if (minting === undefined) {
      minting = this.mint(app, installation, key, signal).finally(() => this.minting.delete(key))
      this.minting.set(key, minting)
    }
    return { kind: "bearer", token: await minting, bucket }
  }

  private async mint(app: App, installation: number, key: string, signal?: AbortSignal) {
    const reply = await this.client.request(
      `${endpoints(app.host).api}/app/installations/${installation}/access_tokens`,
      {
        credential: await this.jwt(app),
        method: "POST",
        ...(signal === undefined ? {} : { signal }),
      },
    )
    const body = reply.body as { token?: string; expires_at?: string } | null
    if (reply.status !== 201 || typeof body?.token !== "string") {
      throw new GitHubError(reply.status, `Installation ${installation} has no token`)
    }
    const expiresAt = Date.parse(body.expires_at ?? "") || this.now() + 60 * 60_000
    this.tokens.set(key, { token: body.token, expiresAt })
    return body.token
  }

  /** Forgets the tokens of an installation (removed, suspended) or of a whole app. */
  forget(app: string, installation?: number) {
    for (const key of this.tokens.keys()) {
      if (
        installation === undefined ? key.startsWith(`${app}:`) : key === `${app}:${installation}`
      ) {
        this.tokens.delete(key)
      }
    }
  }

  /**
   * The credential to read a repository's content with: its own installation's token when one is
   * confirmed, running and in use, otherwise (for public repositories) any such installation on
   * the same host. `null` when the host has none.
   */
  async readerFor(
    host: string,
    repository: { readonly app: string | null; readonly installation: number | null } | null,
    signal?: AbortSignal,
  ): Promise<{ readonly app: App; readonly credential: Credential } | null> {
    const rows = await this.host.db.query<InstallationRow & { readonly host: string }>(
      `select i.*, a.host from installations i join apps a on a.id = i.app
       where a.host = $1 and i.confirmed_at is not null and not i.suspended
       order by (i.app = $2 and i.id = $3) desc, i.seen_at`,
      [host, repository?.app ?? null, repository?.installation ?? null],
    )
    let row: (typeof rows)[number] | undefined
    for (const candidate of rows) {
      if (await this.inUse(host, candidate.account_login)) {
        row = candidate
        break
      }
    }
    if (row === undefined) return null
    const app = await this.get(row.app)
    if (app === null) return null
    return { app, credential: await this.installationCredential(app, Number(row.id), signal) }
  }
}
