/**
 * Whether one person may see a repository's things, decided before any of its content is fetched.
 * Public repositories, as far as the component knows: everyone who can read the place the address
 * is written in. Anything else (private, internal, or not known here) is decided with the person's
 * own token alone, one conditional request per repository, so a private repository they cannot
 * see and one that does not exist cost the same and get the same answer; a person without a
 * linked account is asked to connect one, without GitHub being asked at all.
 *
 * Answers are kept per person and repository for a few minutes (one while no events about the
 * repository arrive), and each says until when it holds, so the host keeps it no longer. Events
 * about membership, repositories and installations drop them and raise a generation: an answer
 * GitHub gave before that is not kept.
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

export interface Decision {
  readonly seen: Seen
  /** Epoch milliseconds until which it holds; `null` for one that is not kept per person. */
  readonly until: number | null
}

const hostScope = (host: string) => `host:${host}`
const userScope = (userId: string) => `user:${userId}`

export class Visibility {
  constructor(
    private readonly host: ServerHost,
    private readonly apps: Apps,
    private readonly accounts: Accounts,
    private readonly repositories: Repositories,
    private readonly timings: GitHubTimings,
    private readonly now: () => number,
    private readonly eventsReach: (repository: Repository | null) => Promise<boolean>,
  ) {}

  /**
   * What the person may see of a repository named by a key, known here or not. Throws on errors;
   * the caller answers hidden and keeps nothing.
   */
  async decide(
    userId: string,
    host: string,
    repo: RepoName,
    signal: AbortSignal,
  ): Promise<Decision> {
    const id = "id" in repo ? repo.id : this.repositories.idOf(host, repo.owner, repo.name)
    const known = id === undefined ? null : await this.repositories.byId(host, id)
    if (known !== null) return this.decision(userId, known, signal)
    return this.ask(userId, host, repo, null, signal)
  }

  /** What the person may see of a repository known here. Throws on errors. */
  async of(userId: string, repository: Repository, signal: AbortSignal): Promise<Seen> {
    return (await this.decision(userId, repository, signal)).seen
  }

  private decision(userId: string, repository: Repository, signal: AbortSignal) {
    if (repository.private === false)
      return Promise.resolve({ seen: "public", until: null } as const)
    return this.ask(userId, repository.host, { id: repository.id }, repository, signal)
  }

  /** The person's own token's answer, kept a few minutes whatever it was. */
  private async ask(
    userId: string,
    host: string,
    repo: RepoName,
    repository: Repository | null,
    signal: AbortSignal,
  ): Promise<Decision> {
    const credentials: Array<{ readonly app: App; readonly credential: Credential }> = []
    for (const app of await this.apps.onHost(host)) {
      const credential = await this.accounts.credential(userId, app, signal)
      if (credential !== null) credentials.push({ app, credential })
    }
    if (credentials.length === 0) return { seen: "connect", until: null }
    const keepMs = (await this.eventsReach(repository))
      ? this.timings.visibilityMs
      : this.timings.cardWithoutEventsMs
    const ref = repoPart(repo)
    const [kept] = await this.host.db.query<{
      visible: boolean
      checked_at: Date
      etag: string | null
    }>(
      "select visible, checked_at, etag from visibility where user_id = $1 and host = $2 and ref = $3",
      [userId, host, ref],
    )
    if (kept !== undefined && kept.checked_at.getTime() + keepMs > this.now()) {
      return {
        seen: kept.visible ? "visible" : "hidden",
        until: kept.checked_at.getTime() + keepMs,
      }
    }
    // Read before GitHub is asked: an event that drops answers meanwhile raises it.
    const [generation] = await this.host.db.query<{ host: string; user: string }>(
      `select coalesce((select value from generations where scope = $1), 0) as host,
              coalesce((select value from generations where scope = $2), 0) as user`,
      [hostScope(host), userScope(userId)],
    )
    const checkedAt = this.now()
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
      `insert into visibility (user_id, host, ref, visible, checked_at, etag)
       select $1, $2, $3, $4, $5, $6
       where coalesce((select value from generations where scope = $7), 0) = $8
         and coalesce((select value from generations where scope = $9), 0) = $10
       on conflict (user_id, host, ref) do update set visible = excluded.visible,
         checked_at = excluded.checked_at, etag = excluded.etag`,
      [
        userId,
        host,
        keptAs,
        visible,
        new Date(checkedAt),
        etag,
        hostScope(host),
        generation!.host,
        userScope(userId),
        generation!.user,
      ],
    )
    return { seen: visible ? "visible" : "hidden", until: checkedAt + keepMs }
  }

  /**
   * Drops what people may see of some repositories, or everything one person may see, and raises
   * the generation, so an answer GitHub gave before is not kept.
   */
  async forget(
    scope:
      | { readonly userId: string }
      | { readonly host: string; readonly repositories?: ReadonlyArray<number> },
  ) {
    await this.host.db.query(
      `insert into generations (scope, value) values ($1, 1)
       on conflict (scope) do update set value = generations.value + 1`,
      ["userId" in scope ? userScope(scope.userId) : hostScope(scope.host)],
    )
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
