/**
 * Whether one person may see a repository's things. Public repositories: everyone who can read
 * the place the address is written in. Private and internal ones: only a person whose own GitHub
 * token sees the repository, through the repositories of the installation their token lists or,
 * for one it does not list, the repository itself. A person without a linked account is asked to
 * connect one. Answers are kept per person and repository for a few minutes; events about
 * membership, repositories and installations drop them.
 */
import type { ServerHost } from "@audit/component-sdk/server"
import type { Accounts } from "./accounts.ts"
import type { App, Apps } from "./apps.ts"
import { type Credential, endpoints, nextPage } from "./client.ts"
import type { GitHubTimings } from "./options.ts"
import type { Repository } from "./repositories.ts"

export type Seen = "visible" | "hidden" | "connect"

export class Visibility {
  constructor(
    private readonly host: ServerHost,
    private readonly apps: Apps,
    private readonly accounts: Accounts,
    private readonly timings: GitHubTimings,
    private readonly now: () => number,
    private readonly eventsFlow: (host: string) => Promise<boolean>,
  ) {}

  /** How long answers are kept: a minute while nothing tells us of changes. */
  private async keepMs(host: string) {
    return (await this.eventsFlow(host))
      ? this.timings.visibilityMs
      : this.timings.cardWithoutEventsMs
  }

  /** Throws on errors; the caller answers hidden and keeps nothing. */
  async of(userId: string, repository: Repository, signal: AbortSignal): Promise<Seen> {
    if (repository.private === false) return "visible"
    const [kept] = await this.host.db.query<{ visible: boolean; checked_at: Date }>(
      "select visible, checked_at from visibility where user_id = $1 and host = $2 and repository = $3",
      [userId, repository.host, repository.id],
    )
    if (
      kept !== undefined &&
      kept.checked_at.getTime() + (await this.keepMs(repository.host)) > this.now()
    ) {
      return kept.visible ? "visible" : "hidden"
    }
    const apps = (await this.apps.onHost(repository.host)).toSorted(
      (a, b) => Number(b.id === repository.app) - Number(a.id === repository.app),
    )
    let linked = false
    let visible = false
    for (const app of apps) {
      const credential = await this.accounts.credential(userId, app, signal)
      if (credential === null) continue
      linked = true
      if (await this.sees(userId, app, credential, repository, signal)) {
        visible = true
        break
      }
    }
    if (!linked) return "connect"
    await this.host.db.query(
      `insert into visibility (user_id, host, repository, visible, checked_at) values ($1, $2, $3, $4, $5)
       on conflict (user_id, host, repository) do update set visible = excluded.visible, checked_at = excluded.checked_at`,
      [userId, repository.host, repository.id, visible, new Date(this.now())],
    )
    return visible ? "visible" : "hidden"
  }

  private async sees(
    userId: string,
    app: App,
    credential: Credential,
    repository: Repository,
    signal: AbortSignal,
  ): Promise<boolean> {
    if (repository.app === app.id && repository.installation !== null) {
      const listed = await this.listed(userId, app, repository.installation, credential, signal)
      if (listed?.includes(repository.id)) return true
    }
    // Not listed (no explicit permission there, or another installation): ask for it directly.
    const reply = await this.apps.client.request(
      `${endpoints(app.host).api}/repositories/${repository.id}`,
      {
        credential,
        signal,
      },
    )
    return reply.status === 200
  }

  /** The repositories of an installation the person's token lists, with a conditional request. */
  private async listed(
    userId: string,
    app: App,
    installation: number,
    credential: Credential,
    signal: AbortSignal,
  ): Promise<ReadonlyArray<number> | null> {
    const [kept] = await this.host.db.query<{
      repositories: ReadonlyArray<string>
      etag: string | null
      fetched_at: Date
    }>(
      "select repositories, etag, fetched_at from user_repositories where user_id = $1 and app = $2 and installation = $3",
      [userId, app.id, installation],
    )
    if (
      kept !== undefined &&
      kept.fetched_at.getTime() + (await this.keepMs(app.host)) > this.now()
    ) {
      return kept.repositories.map(Number)
    }
    const api = endpoints(app.host).api
    let url: string | null = `${api}/user/installations/${installation}/repositories?per_page=100`
    const ids: Array<number> = []
    let etag: string | null = null
    for (let page = 0; url !== null && page < 50; page++) {
      const reply = await this.apps.client.request(url, {
        credential,
        signal,
        ...(page === 0 && kept !== undefined ? { etag: kept.etag } : {}),
      })
      if (reply.status === 304 && kept !== undefined) {
        await this.host.db.query(
          "update user_repositories set fetched_at = $4 where user_id = $1 and app = $2 and installation = $3",
          [userId, app.id, installation, new Date(this.now())],
        )
        return kept.repositories.map(Number)
      }
      // 403 or 404: the person cannot see this installation at all.
      if (reply.status !== 200) return null
      if (page === 0) etag = reply.etag
      const body = reply.body as { repositories?: ReadonlyArray<{ id: number }> }
      ids.push(...(body.repositories ?? []).map((repository) => repository.id))
      url = nextPage(reply.link)
    }
    await this.host.db.query(
      `insert into user_repositories (user_id, app, installation, repositories, etag, fetched_at)
       values ($1, $2, $3, $4::bigint[], $5, $6)
       on conflict (user_id, app, installation) do update set repositories = excluded.repositories,
         etag = excluded.etag, fetched_at = excluded.fetched_at`,
      [userId, app.id, installation, ids, etag, new Date(this.now())],
    )
    return ids
  }

  /** Drops what people may see of some repositories, or everything one person may see. */
  async forget(
    scope:
      | { readonly userId: string }
      | { readonly host: string; readonly repositories?: ReadonlyArray<number> },
  ) {
    if ("userId" in scope) {
      await this.host.db.query("delete from visibility where user_id = $1", [scope.userId])
      await this.host.db.query("delete from user_repositories where user_id = $1", [scope.userId])
      return
    }
    await this.host.db.query(
      "delete from visibility where host = $1 and ($2::bigint[] is null or repository = any($2::bigint[]))",
      [scope.host, scope.repositories ?? null],
    )
    await this.host.db.query(
      "delete from user_repositories where app in (select id from apps where host = $1)",
      [scope.host],
    )
  }
}
