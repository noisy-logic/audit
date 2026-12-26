/**
 * Installations of the apps. GitHub's word (a webhook, or the `installation_id` its redirect
 * carries, which anyone can forge) only records one as pending; it counts once an admin's own
 * GitHub token lists it among the installations they can reach, and only on an allowed account.
 */
import type { Acting, ServerHost } from "@audit/component-sdk/server"
import type { App, Apps } from "./apps.ts"
import { type Credential, endpoints, nextPage } from "./client.ts"
import type { Policy } from "./policy.ts"
import type { Repositories } from "./repositories.ts"

interface GitHubInstallation {
  readonly id: number
  readonly app_id: number
  readonly account: { readonly login: string; readonly id: number; readonly type: string } | null
  readonly suspended_at?: string | null
}

export class InstallationRefused extends Error {}

export class Installations {
  constructor(
    private readonly host: ServerHost,
    private readonly apps: Apps,
    private readonly repositories: Repositories,
    private readonly policy: Policy,
    /** Everyone's answers about the host's repositories are dropped. */
    private readonly changed: (host: string) => Promise<void>,
  ) {}

  /** Records an installation GitHub told us of, as pending unless it was confirmed before. */
  async note(app: App, installation: GitHubInstallation): Promise<void> {
    if (installation.account === null) return
    await this.host.db.query(
      `insert into installations (app, id, account_login, account_id, account_type, suspended)
       values ($1, $2, $3, $4, $5, $6)
       on conflict (app, id) do update set account_login = excluded.account_login,
         account_type = excluded.account_type, suspended = excluded.suspended, seen_at = now()`,
      [
        app.id,
        installation.id,
        installation.account.login,
        installation.account.id,
        installation.account.type,
        installation.suspended_at !== null && installation.suspended_at !== undefined,
      ],
    )
  }

  /** What GitHub says of an installation now, asked with the app's own token. */
  async fetch(app: App, id: number, signal: AbortSignal): Promise<GitHubInstallation | null> {
    const reply = await this.apps.client.request(
      `${endpoints(app.host).api}/app/installations/${id}`,
      { credential: await this.apps.jwt(app), signal },
    )
    return reply.status === 200 ? (reply.body as GitHubInstallation) : null
  }

  /**
   * Confirms an installation of `app` for the person whose token is `credential`: it must be
   * among the installations their token reaches, belong to this app and to an allowed account.
   */
  async confirm(
    app: App,
    id: number,
    as: Acting & { readonly userId: string },
    credential: Credential,
  ): Promise<void> {
    let url: string | null = `${endpoints(app.host).api}/user/installations?per_page=100`
    let found: GitHubInstallation | undefined
    for (let page = 0; url !== null && found === undefined && page < 20; page++) {
      const reply = await this.apps.client.request(url, { credential })
      if (reply.status !== 200) break
      const body = reply.body as { installations?: ReadonlyArray<GitHubInstallation> }
      found = body.installations?.find((item) => item.id === id && item.app_id === app.appId)
      url = nextPage(reply.link, app.host)
    }
    if (found === undefined || found.account === null) {
      throw new InstallationRefused("Your GitHub account does not reach that installation")
    }
    if (!(await this.policy.ownerAllowed(found.account.login))) {
      throw new InstallationRefused(`Installations on ${found.account.login} are not allowed here`)
    }
    await this.note(app, found)
    await this.host.db.query(
      "update installations set confirmed_by = $3, confirmed_at = now() where app = $1 and id = $2",
      [app.id, id, as.userId],
    )
    await this.repositories.syncInstallation(app.id, id)
    await this.changed(app.host)
    await this.host.trail.record({
      action: "installation.confirmed",
      as,
      details: { host: app.host, app: app.slug, installation: id, account: found.account.login },
    })
  }

  /** Forgets an installation here (GitHub keeps it until someone uninstalls the app there). */
  async remove(app: App, id: number, as: Acting | null): Promise<void> {
    const removed = await this.host.db.query<{ account_login: string; confirmed_at: Date | null }>(
      "delete from installations where app = $1 and id = $2 returning account_login, confirmed_at",
      [app.id, id],
    )
    // What only its token could read goes with it, not after a day.
    await this.host.db.query(
      `delete from cards c using repositories r
       where r.host = c.host and r.id = c.repository and r.app = $1 and r.installation = $2`,
      [app.id, id],
    )
    await this.host.db.query(
      "update repositories set app = null, installation = null where app = $1 and installation = $2",
      [app.id, id],
    )
    this.apps.forget(app.id, id)
    // Anyone can install a public app: one never confirmed here changed nothing anyone sees.
    if (removed[0] !== undefined && removed[0].confirmed_at !== null) await this.changed(app.host)
    if (as !== null && removed.length > 0) {
      await this.host.trail.record({
        action: "installation.removed",
        as,
        details: {
          host: app.host,
          app: app.slug,
          installation: id,
          account: removed[0]!.account_login,
        },
      })
    }
  }

  /** An `installation` event: fetched again rather than trusted. */
  async onEvent(app: App, action: string, id: number, signal: AbortSignal): Promise<void> {
    if (action === "deleted") {
      await this.remove(app, id, null)
      return
    }
    const now = await this.fetch(app, id, signal)
    if (now === null) {
      await this.remove(app, id, null)
      return
    }
    await this.note(app, now)
    this.apps.forget(app.id, id)
    const known = await this.apps.installation(app.id, id)
    // Anyone can install a public app: one not confirmed here changes nothing anyone sees.
    if (known?.confirmed !== true) return
    if (!known.suspended) await this.repositories.syncInstallation(app.id, id, signal)
    await this.changed(app.host)
  }
}
