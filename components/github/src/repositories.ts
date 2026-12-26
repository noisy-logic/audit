/**
 * What the component knows of repositories: id, current name, every name it was known by,
 * whether it is private, and which installation reads it. Names live in memory too, so `parse`
 * can key an address by the repository's id without I/O; every instance reloads them each minute.
 */
import type { ServerHost } from "@audit/component-sdk/server"
import type { Apps } from "./apps.ts"
import { endpoints, nextPage } from "./client.ts"
import type { RepoName } from "./keys.ts"

export interface Repository {
  readonly host: string
  readonly id: number
  readonly owner: string
  readonly name: string
  /** Private or internal; `null` until known. */
  readonly private: boolean | null
  readonly app: string | null
  readonly installation: number | null
}

/** A repository as GitHub's REST API gives it. */
export interface RestRepository {
  readonly id: number
  readonly node_id?: string
  readonly name: string
  readonly owner: { readonly login: string }
  readonly private: boolean
  readonly visibility?: string
}

interface Row {
  readonly host: string
  readonly id: string
  readonly owner: string
  readonly name: string
  readonly private: boolean | null
  readonly app: string | null
  readonly installation: string | null
}

const repositoryOf = (row: Row): Repository => ({
  host: row.host,
  id: Number(row.id),
  owner: row.owner,
  name: row.name,
  private: row.private,
  app: row.app,
  installation: row.installation === null ? null : Number(row.installation),
})

const nameKey = (host: string, owner: string, name: string) =>
  `${host}/${owner.toLowerCase()}/${name.toLowerCase()}`

/** Private and internal repositories are both closed to people outside them. */
export const isClosed = (repository: RestRepository) =>
  repository.private || (repository.visibility !== undefined && repository.visibility !== "public")

export class Repositories {
  private names = new Map<string, number>()

  constructor(
    private readonly host: ServerHost,
    private readonly apps: Apps,
  ) {}

  /** The id of a repository by a name it had, from memory. */
  idOf(host: string, owner: string, name: string): number | undefined {
    return this.names.get(nameKey(host, owner, name))
  }

  async load(): Promise<void> {
    const rows = await this.host.db.query<{ host: string; full_name: string; repository: string }>(
      "select host, full_name, repository from repository_names",
    )
    this.names = new Map(
      rows.map((row) => [`${row.host}/${row.full_name}`, Number(row.repository)]),
    )
  }

  async byId(host: string, id: number): Promise<Repository | null> {
    const [row] = await this.host.db.query<Row>(
      "select * from repositories where host = $1 and id = $2",
      [host, id],
    )
    return row === undefined ? null : repositoryOf(row)
  }

  /** Stores what GitHub said of a repository, under its current name and every earlier one. */
  async learn(
    host: string,
    repository: RestRepository,
    reader?: { readonly app: string; readonly installation: number } | null,
    alias?: { readonly owner: string; readonly name: string },
  ): Promise<Repository> {
    const owner = repository.owner.login
    const [row] = await this.host.db.query<Row>(
      `insert into repositories (host, id, node_id, owner, name, private, app, installation, checked_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, now())
       on conflict (host, id) do update set
         node_id = coalesce(excluded.node_id, repositories.node_id),
         owner = excluded.owner, name = excluded.name, private = excluded.private,
         app = case when $9 then excluded.app else repositories.app end,
         installation = case when $9 then excluded.installation else repositories.installation end,
         checked_at = now()
       returning *`,
      [
        host,
        repository.id,
        repository.node_id ?? null,
        owner,
        repository.name,
        isClosed(repository),
        reader?.app ?? null,
        reader?.installation ?? null,
        reader !== undefined,
      ],
    )
    const names = [{ owner, name: repository.name }, ...(alias === undefined ? [] : [alias])]
    for (const known of names) {
      const full = `${known.owner}/${known.name}`.toLowerCase()
      await this.host.db.query(
        `insert into repository_names (host, full_name, repository) values ($1, $2, $3)
         on conflict (host, full_name) do update set repository = excluded.repository`,
        [host, full, repository.id],
      )
      this.names.set(`${host}/${full}`, repository.id)
    }
    return repositoryOf(row!)
  }

  /** Whether it is private or internal, as a fresh answer from GitHub said. */
  async setPrivate(host: string, id: number, closed: boolean): Promise<void> {
    await this.host.db.query("update repositories set private = $3 where host = $1 and id = $2", [
      host,
      id,
      closed,
    ])
  }

  /** GitHub was asked about it now; `etag` makes the next look a conditional request. */
  async checked(host: string, id: number, etag: string | null): Promise<void> {
    await this.host.db.query(
      "update repositories set checked_at = now(), etag = $3 where host = $1 and id = $2",
      [host, id, etag],
    )
  }

  /**
   * Another repository answers to this one's name: it was deleted, renamed or transferred
   * without us hearing. Its names go, and it counts as closed until GitHub answers for its id.
   */
  async lostName(host: string, id: number): Promise<void> {
    await this.host.db.query("update repositories set private = true where host = $1 and id = $2", [
      host,
      id,
    ])
    const gone = await this.host.db.query<{ full_name: string }>(
      "delete from repository_names where host = $1 and repository = $2 returning full_name",
      [host, id],
    )
    for (const { full_name } of gone) this.names.delete(`${host}/${full_name}`)
  }

  /**
   * The repository a key names, asking GitHub (with an installation's token) when it is not
   * known yet. `null` when it does not exist or nobody here can read it.
   */
  async find(host: string, repo: RepoName, signal?: AbortSignal): Promise<Repository | null> {
    const id = "id" in repo ? repo.id : this.idOf(host, repo.owner, repo.name)
    if (id !== undefined) {
      const known = await this.byId(host, id)
      if (known !== null) return known
    }
    const reader = await this.apps.readerFor(host, null, signal)
    if (reader === null) return null
    const path =
      id !== undefined
        ? `/repositories/${id}`
        : `/repos/${encodeURIComponent("owner" in repo ? repo.owner : "")}/${encodeURIComponent("name" in repo ? repo.name : "")}`
    const reply = await this.apps.client.request(`${endpoints(host).api}${path}`, {
      credential: reader.credential,
      ...(signal === undefined ? {} : { signal }),
    })
    if (reply.status !== 200) return null
    return this.learn(
      host,
      reply.body as RestRepository,
      undefined,
      "owner" in repo ? repo : undefined,
    )
  }

  /**
   * Lists an installation's repositories with its token and records which installation reads
   * them; ones it no longer lists lose it.
   */
  async syncInstallation(app: string, installation: number): Promise<void> {
    const found = await this.apps.get(app)
    if (found === null) return
    const credential = await this.apps.installationCredential(found, installation)
    const ids: Array<number> = []
    let url: string | null = `${endpoints(found.host).api}/installation/repositories?per_page=100`
    for (let page = 0; url !== null && page < 100; page++) {
      const reply = await this.apps.client.request(url, { credential })
      if (reply.status !== 200)
        throw new Error(`Listing installation ${installation} answered ${reply.status}`)
      const body = reply.body as { repositories?: ReadonlyArray<RestRepository> }
      for (const repository of body.repositories ?? []) {
        await this.learn(found.host, repository, { app, installation })
        ids.push(repository.id)
      }
      url = nextPage(reply.link)
    }
    await this.host.db.query(
      `update repositories set app = null, installation = null
       where app = $1 and installation = $2 and not (id = any($3::bigint[]))`,
      [app, installation, ids],
    )
  }
}
