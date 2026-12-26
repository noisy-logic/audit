/**
 * Whether one person may see a repository's things, decided before any of its content is fetched.
 * Public repositories, as far as the component knows: everyone who can read the place the address
 * is written in. Anything else (private, internal, or not known here) is decided with the person's
 * own token alone, one conditional request per repository, so a private repository they cannot
 * see and one that does not exist cost the same and get the same answer; a person without a
 * linked account is asked to connect one, without GitHub being asked at all. Answers are kept per
 * person and repository for a few minutes; events about membership, repositories and
 * installations drop them.
 */
import type { ServerHost } from "@audit/component-sdk/server"
import type { Accounts } from "./accounts.ts"
import type { App, Apps } from "./apps.ts"
import { type Credential, endpoints } from "./client.ts"
import { repoPart, type RepoName } from "./keys.ts"
import type { GitHubTimings } from "./options.ts"
import { pathOf, type Repositories, type Repository, type RestRepository } from "./repositories.ts"

/** `public`: anyone may see it; `visible`: the person's own token sees it. */
export type Seen = "public" | "visible" | "hidden" | "connect"

export class Visibility {
  constructor(
    private readonly host: ServerHost,
    private readonly apps: Apps,
    private readonly accounts: Accounts,
    private readonly repositories: Repositories,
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

  /**
   * What the person may see of a repository named by a key, known here or not. Throws on errors;
   * the caller answers hidden and keeps nothing.
   */
  async decide(userId: string, host: string, repo: RepoName, signal: AbortSignal): Promise<Seen> {
    const id = "id" in repo ? repo.id : this.repositories.idOf(host, repo.owner, repo.name)
    const known = id === undefined ? null : await this.repositories.byId(host, id)
    if (known !== null) return this.of(userId, known, signal)
    return this.ask(userId, host, repo, signal)
  }

  /** What the person may see of a repository known here. Throws on errors. */
  async of(userId: string, repository: Repository, signal: AbortSignal): Promise<Seen> {
    if (repository.private === false) return "public"
    return this.ask(userId, repository.host, { id: repository.id }, signal)
  }

  /** The person's own token's answer, kept a few minutes whatever it was. */
  private async ask(
    userId: string,
    host: string,
    repo: RepoName,
    signal: AbortSignal,
  ): Promise<Seen> {
    const credentials: Array<{ readonly app: App; readonly credential: Credential }> = []
    for (const app of await this.apps.onHost(host)) {
      const credential = await this.accounts.credential(userId, app, signal)
      if (credential !== null) credentials.push({ app, credential })
    }
    if (credentials.length === 0) return "connect"
    const ref = repoPart(repo)
    const [kept] = await this.host.db.query<{
      visible: boolean
      checked_at: Date
      etag: string | null
    }>(
      "select visible, checked_at, etag from visibility where user_id = $1 and host = $2 and ref = $3",
      [userId, host, ref],
    )
    if (kept !== undefined && kept.checked_at.getTime() + (await this.keepMs(host)) > this.now()) {
      return kept.visible ? "visible" : "hidden"
    }
    let visible = false
    let etag: string | null = null
    let keptAs = ref
    for (const { credential } of credentials) {
      const reply = await this.apps.client.request(`${endpoints(host).api}${pathOf(repo)}`, {
        credential,
        signal,
        etag: kept?.visible === true ? kept.etag : null,
      })
      if (reply.status === 304) {
        visible = true
        etag = kept?.etag ?? null
        break
      }
      if (reply.status === 200) {
        // What their token says of it is true for everyone: whether it is public, its names.
        // Known now, it is looked up by id from here on.
        const learned = await this.repositories.learn(
          host,
          reply.body as RestRepository,
          undefined,
          "id" in repo ? undefined : repo,
        )
        visible = true
        etag = reply.etag
        keptAs = repoPart({ id: learned.id })
        break
      }
      if (reply.status !== 404 && reply.status !== 403)
        throw new Error(`GitHub answered ${reply.status} for a repository`)
    }
    await this.host.db.query(
      `insert into visibility (user_id, host, ref, visible, checked_at, etag) values ($1, $2, $3, $4, $5, $6)
       on conflict (user_id, host, ref) do update set visible = excluded.visible,
         checked_at = excluded.checked_at, etag = excluded.etag`,
      [userId, host, keptAs, visible, new Date(this.now()), etag],
    )
    return visible ? "visible" : "hidden"
  }

  /** Drops what people may see of some repositories, or everything one person may see. */
  async forget(
    scope:
      | { readonly userId: string }
      | { readonly host: string; readonly repositories?: ReadonlyArray<number> },
  ) {
    if ("userId" in scope) {
      await this.host.db.query("delete from visibility where user_id = $1", [scope.userId])
      return
    }
    await this.host.db.query(
      "delete from visibility where host = $1 and ($2::text[] is null or ref = any($2::text[]))",
      [scope.host, scope.repositories?.map((id) => repoPart({ id })) ?? null],
    )
    // Installations or access changed: a repository missed before may be readable now.
    if (scope.repositories === undefined)
      await this.host.db.query("delete from lookups where host = $1", [scope.host])
  }
}
