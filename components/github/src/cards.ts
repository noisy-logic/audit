/**
 * The content cache: a card per key, fetched with an installation's token and shared by everyone
 * the visibility check lets see it. Keys not cached (or stale) are fetched in one GraphQL query
 * per installation; comments, which GraphQL cannot fetch by id, through REST. A card is reused
 * for a day while events arrive (they mark it stale) and for a minute otherwise. When GitHub's
 * limit is spent, a stale card is served rather than none.
 */
import type { LocalizedText } from "@audit/component-sdk/manifest"
import type { LinkCard, ServerHost } from "@audit/component-sdk/server"
import type { Apps } from "./apps.ts"
import { type Credential, endpoints, RateLimited, withinApi } from "./client.ts"
import {
  type GqlAnswer,
  type GqlCommit,
  type GqlIssue,
  type GqlPerson,
  type GqlPull,
  type GqlRelease,
  type GqlRepository,
  withFragments,
} from "./graphql.ts"
import { fileSplits, isRepoName, type Target } from "./keys.ts"
import type { Repositories, Repository } from "./repositories.ts"

export interface Content {
  /** Where the thing lives now: what visibility is decided on. */
  readonly repository: Repository
  /** `null`: it does not exist, or no installation here can read it. */
  readonly card: LinkCard | null
  readonly number: number | null
}

interface CardRow {
  readonly key: string
  readonly host: string
  readonly repository: string
  readonly number: number | null
  readonly card: LinkCard | null
  readonly missing: boolean
  readonly fetched_at: Date
  readonly stale: boolean
}

/** Keys per GraphQL query: GitHub limits a query's cost and its nodes. */
const BATCH = 25
/** Moves of one issue followed from a key's address. */
const MAX_MOVES = 5

const people = (author: GqlPerson | null, assignees: ReadonlyArray<GqlPerson> = []) => [
  ...(author === null ? [] : [{ name: author.login, ...avatar(author), role: "author" }]),
  ...assignees.map((person) => ({ name: person.login, ...avatar(person), role: "assignee" })),
]

const avatar = (person: GqlPerson) =>
  person.avatarUrl?.startsWith("https:") ? { avatarUrl: person.avatarUrl } : {}

const labelsOf = (labels: { readonly nodes: ReadonlyArray<{ name: string; color: string }> }) =>
  labels.nodes.map((label) => ({ name: label.name, color: `#${label.color}` }))

const checksLabel: Readonly<Record<string, string>> = {
  SUCCESS: "Passing",
  FAILURE: "Failing",
  ERROR: "Failing",
  PENDING: "Pending",
  EXPECTED: "Pending",
}

const reviewLabel: Readonly<Record<string, string>> = {
  APPROVED: "Approved",
  CHANGES_REQUESTED: "Changes requested",
  REVIEW_REQUIRED: "Review required",
}

/** The card's own words, in each language the app speaks; GitHub's texts stay as they are. */
const TEXT = {
  issue: { en: "Issue", es: "Issue", "pt-BR": "Issue" },
  pull: { en: "Pull request", es: "Pull request", "pt-BR": "Pull request" },
  repo: { en: "Repository", es: "Repositorio", "pt-BR": "Repositório" },
  commit: { en: "Commit", es: "Commit", "pt-BR": "Commit" },
  release: { en: "Release", es: "Versión", "pt-BR": "Versão" },
  file: { en: "File", es: "Archivo", "pt-BR": "Arquivo" },
  comment: { en: "Comment", es: "Comentario", "pt-BR": "Comentário" },
  open: { en: "Open", es: "Abierto", "pt-BR": "Aberto" },
  completed: {
    en: "Closed as completed",
    es: "Cerrado como completado",
    "pt-BR": "Fechado como concluído",
  },
  notPlanned: {
    en: "Closed as not planned",
    es: "Cerrado como no planificado",
    "pt-BR": "Fechado como não planejado",
  },
  merged: { en: "Merged", es: "Fusionado", "pt-BR": "Mesclado" },
  closed: { en: "Closed", es: "Cerrado", "pt-BR": "Fechado" },
  draft: { en: "Draft", es: "Borrador", "pt-BR": "Rascunho" },
  private: { en: "Private", es: "Privado", "pt-BR": "Privado" },
  public: { en: "Public", es: "Público", "pt-BR": "Público" },
  prerelease: { en: "Pre-release", es: "Versión preliminar", "pt-BR": "Pré-lançamento" },
  published: { en: "Published", es: "Publicada", "pt-BR": "Publicada" },
  checks: { en: "Checks", es: "Comprobaciones", "pt-BR": "Verificações" },
  review: { en: "Review", es: "Revisión", "pt-BR": "Revisão" },
  stars: { en: "Stars", es: "Estrellas", "pt-BR": "Estrelas" },
  language: { en: "Language", es: "Lenguaje", "pt-BR": "Linguagem" },
  lines: { en: "Lines", es: "Líneas", "pt-BR": "Linhas" },
  comments: { en: "Comments", es: "Comentarios", "pt-BR": "Comentários" },
  size: { en: "Size", es: "Tamaño", "pt-BR": "Tamanho" },
} as const satisfies Record<string, LocalizedText>

/** A count worth a field: none at zero. */
const count = (value: number) => (value > 0 ? String(value) : undefined)

/** A pull request's size as GitHub shows it: lines added and removed, then files. */
const sizeOf = (pull: GqlPull) =>
  pull.additions + pull.deletions === 0
    ? undefined
    : `+${pull.additions} −${pull.deletions} · ${pull.changedFiles}`

/**
 * The kind of a card as the cache records it, for events that make some kinds stale: by its icon,
 * since the kind it shows is in the reader's language.
 */
const KIND_BY_ICON: Readonly<Record<string, string>> = {
  "circle-dot": "issue",
  "git-pull-request": "pull",
  "book-marked": "repo",
  "git-commit-horizontal": "commit",
  tag: "release",
  "file-code": "file",
  "message-square": "comment",
}

const fields = (entries: ReadonlyArray<readonly [LocalizedText, string | undefined | null]>) =>
  entries.flatMap(([label, value]) =>
    value === undefined || value === null ? [] : [{ label, value }],
  )

export const issueCard = (item: GqlIssue | GqlPull): LinkCard => {
  const subtitle = `${item.repository.nameWithOwner} #${item.number}`
  const common = {
    title: item.title,
    subtitle,
    url: item.url,
    people: people(item.author, item.assignees.nodes),
    labels: labelsOf(item.labels),
    updatedAt: item.updatedAt,
  }
  if (item.__typename === "Issue") {
    const status =
      item.state === "OPEN"
        ? { label: TEXT.open, tone: "open" as const }
        : item.stateReason === "NOT_PLANNED" || item.stateReason === "DUPLICATE"
          ? { label: TEXT.notPlanned, tone: "closed" as const }
          : { label: TEXT.completed, tone: "done" as const }
    return {
      kind: TEXT.issue,
      icon: "circle-dot",
      status,
      fields: fields([[TEXT.comments, count(item.comments.totalCount)]]),
      ...common,
    }
  }
  const status = item.merged
    ? { label: TEXT.merged, tone: "done" as const }
    : item.state === "CLOSED"
      ? { label: TEXT.closed, tone: "closed" as const }
      : item.isDraft
        ? { label: TEXT.draft, tone: "draft" as const }
        : { label: TEXT.open, tone: "open" as const }
  const checks = item.commits.nodes[0]?.commit.statusCheckRollup?.state
  return {
    kind: TEXT.pull,
    icon: "git-pull-request",
    status,
    fields: fields([
      [TEXT.checks, checks === undefined ? undefined : checksLabel[checks]],
      [TEXT.review, item.reviewDecision === null ? undefined : reviewLabel[item.reviewDecision]],
      [TEXT.size, sizeOf(item)],
      [TEXT.comments, count(item.comments.totalCount)],
    ]),
    ...common,
  }
}

const repositoryCard = (repo: GqlRepository): LinkCard => ({
  kind: TEXT.repo,
  icon: "book-marked",
  title: repo.nameWithOwner,
  ...(repo.description === null || repo.description === "" ? {} : { subtitle: repo.description }),
  url: repo.url,
  status: { label: repo.isPrivate ? TEXT.private : TEXT.public, tone: "neutral" },
  people: [{ name: repo.owner.login, ...avatar(repo.owner), role: "owner" }],
  fields: fields([
    [TEXT.stars, String(repo.stargazerCount)],
    [TEXT.language, repo.primaryLanguage?.name],
  ]),
  ...(repo.pushedAt === null ? {} : { updatedAt: repo.pushedAt }),
})

const commitCard = (repo: GqlRepository, commit: GqlCommit): LinkCard => {
  const checks = commit.statusCheckRollup?.state
  const author = commit.author?.user ?? (commit.author?.name ? { login: commit.author.name } : null)
  return {
    kind: TEXT.commit,
    icon: "git-commit-horizontal",
    title: commit.messageHeadline,
    subtitle: `${repo.nameWithOwner}@${commit.oid.slice(0, 7)}`,
    url: commit.url,
    people: people(author),
    fields: fields([[TEXT.checks, checks === undefined ? undefined : checksLabel[checks]]]),
    updatedAt: commit.committedDate,
  }
}

const releaseCard = (repo: GqlRepository, release: GqlRelease): LinkCard => ({
  kind: TEXT.release,
  icon: "tag",
  title: release.name || release.tagName,
  subtitle: `${repo.nameWithOwner} ${release.tagName}`,
  url: release.url,
  status: release.isDraft
    ? { label: TEXT.draft, tone: "draft" }
    : release.isPrerelease
      ? { label: TEXT.prerelease, tone: "progress" }
      : { label: TEXT.published, tone: "done" },
  people: people(release.author),
  ...(release.publishedAt === null ? {} : { updatedAt: release.publishedAt }),
})

const fileCard = (
  repo: GqlRepository,
  ref: string,
  file: string,
  path: string,
  lines: string | null,
  web: string,
): LinkCard => {
  const range = lines === null ? null : lines.replace(/L/g, "").replace("-", "–")
  return {
    kind: TEXT.file,
    icon: "file-code",
    title: file,
    subtitle: `${repo.nameWithOwner} @ ${ref}`,
    url: `${web}/${repo.nameWithOwner}/blob/${path}${lines === null ? "" : `#${lines}`}`,
    fields: fields([[TEXT.lines, range]]),
  }
}

/** The first line of a comment, as its title. */
const firstLine = (body: string) => {
  const line =
    body
      .split("\n")
      .find((text) => text.trim() !== "")
      ?.trim() ?? "Comment"
  return line.length > 120 ? `${line.slice(0, 119)}…` : line
}

export class Cards {
  constructor(
    private readonly host: ServerHost,
    private readonly apps: Apps,
    private readonly repositories: Repositories,
    /** How long a card of this repository is reused now: long only while its events arrive. */
    private readonly freshMs: (repository: Repository) => Promise<number>,
    private readonly now: () => number,
  ) {}

  /**
   * The content of each key; a key left out could not be answered now (an error, GitHub's limit
   * without a stale card): the caller treats it as hidden and keeps nothing.
   */
  async get(
    targets: ReadonlyMap<string, Target>,
    signal: AbortSignal,
    /** Asked again after finding a move: a further move is not followed in this call. */
    followed = false,
  ): Promise<Map<string, Content>> {
    const result = new Map<string, Content>()
    const started = new Date(this.now())
    const rows = await this.host.db.query<CardRow>("select * from cards where key = any($1)", [
      [...targets.keys()],
    ])
    const cached = new Map(rows.map((row) => [row.key, row]))
    const wanted: Array<{
      key: string
      target: Target
      repository: Repository
      number: number | null
    }> = []
    for (const [key, target] of targets) {
      const row = cached.get(key)
      if (row !== undefined && !row.stale) {
        const repository = await this.repositories.byId(row.host, Number(row.repository))
        if (
          repository !== null &&
          row.fetched_at.getTime() + (await this.freshMs(repository)) > this.now()
        ) {
          result.set(key, { repository, card: row.missing ? null : row.card, number: row.number })
          continue
        }
      }
      try {
        // A repository nobody here can read leaves the key unanswered: hidden, nothing kept.
        const located = await this.locate(target, signal)
        if (located !== null) wanted.push({ key, target, ...located })
      } catch (error) {
        await this.fallBack(key, row, result, error)
      }
    }
    const groups = new Map<string, typeof wanted>()
    for (const item of wanted) {
      const group = `${item.repository.host}\u0000${item.repository.app ?? ""}\u0000${item.repository.installation ?? ""}`
      groups.set(group, [...(groups.get(group) ?? []), item])
    }
    for (const group of groups.values()) {
      const first = group[0]!.repository
      try {
        const reader = await this.apps.readerFor(first.host, first, signal)
        if (reader === null) continue
        const rest = group.filter(
          (item) => item.target.ref.kind === "comment" || item.target.ref.kind === "review-comment",
        )
        const graph = group.filter((item) => !rest.includes(item))
        for (let at = 0; at < graph.length; at += BATCH) {
          await this.fetchGraph(
            graph.slice(at, at + BATCH),
            reader.credential,
            result,
            signal,
            started,
            followed,
          )
        }
        for (const item of rest)
          await this.fetchComment(item, reader.credential, result, signal, started)
      } catch (error) {
        for (const item of group) {
          if (!result.has(item.key))
            await this.fallBack(item.key, cached.get(item.key), result, error)
        }
      }
    }
    return result
  }

  /** A stale card while GitHub's limit is spent; nothing for other errors. */
  private async fallBack(
    key: string,
    row: CardRow | undefined,
    result: Map<string, Content>,
    error: unknown,
  ) {
    if (!(error instanceof RateLimited)) {
      this.host.log.warn("Fetching a GitHub card failed", { error: String(error) })
      return
    }
    if (row === undefined || row.missing || row.card === null) return
    const repository = await this.repositories.byId(row.host, Number(row.repository))
    if (repository !== null) result.set(key, { repository, card: row.card, number: row.number })
  }

  /**
   * The repository (and number) a key's thing lives at now, following moved issues to the end
   * (a few moves at most); the first place then points straight at the last.
   */
  private async locate(target: Target, signal: AbortSignal) {
    const first = await this.repositories.find(target.host, target.repo, signal)
    if (first === null) return null
    const ref = target.ref
    if (ref.kind !== "issue" && ref.kind !== "pull") return { repository: first, number: null }
    let repository = first
    let number = ref.number
    let steps = 0
    for (; steps < MAX_MOVES; steps++) {
      const [moved] = await this.host.db.query<{ to_repository: string; to_number: number }>(
        "select to_repository, to_number from moved where host = $1 and repository = $2 and number = $3",
        [target.host, repository.id, number],
      )
      if (moved === undefined) break
      const next = await this.repositories.find(
        target.host,
        { id: Number(moved.to_repository) },
        signal,
      )
      if (next === null) return null
      repository = next
      number = moved.to_number
    }
    if (steps > 1) {
      await this.host.db.query(
        "update moved set to_repository = $4, to_number = $5 where host = $1 and repository = $2 and number = $3",
        [target.host, first.id, ref.number, repository.id, number],
      )
    }
    return { repository, number }
  }

  private async fetchGraph(
    items: ReadonlyArray<{
      key: string
      target: Target
      repository: Repository
      number: number | null
    }>,
    credential: Credential,
    result: Map<string, Content>,
    signal: AbortSignal,
    started: Date,
    followed: boolean,
  ) {
    const variables: Record<string, unknown> = {}
    const declarations: Array<string> = []
    const fieldsOf: Array<string> = []
    items.forEach((item, index) => {
      const k = `k${index}`
      variables[`o${index}`] = item.repository.owner
      variables[`n${index}`] = item.repository.name
      declarations.push(`$o${index}: String!`, `$n${index}: String!`)
      const ref = item.target.ref
      let inner = ""
      if (ref.kind === "issue" || ref.kind === "pull") {
        variables[`x${index}`] = item.number
        declarations.push(`$x${index}: Int!`)
        inner = `item: issueOrPullRequest(number: $x${index}) { ...Issue ...Pull }`
      } else if (ref.kind === "commit") {
        variables[`x${index}`] = ref.sha
        declarations.push(`$x${index}: String!`)
        inner = `commit: object(expression: $x${index}) { ...Commit }`
      } else if (ref.kind === "release") {
        variables[`x${index}`] = ref.tag
        declarations.push(`$x${index}: String!`)
        inner = `release(tagName: $x${index}) { ...Release }`
      } else if (ref.kind === "file") {
        inner = fileSplits(ref.path)
          .map((split, at) => {
            variables[`x${index}_${at}`] = `${split.ref}:${split.file}`
            declarations.push(`$x${index}_${at}: String!`)
            return `file${at}: object(expression: $x${index}_${at}) { __typename }`
          })
          .join(" ")
      }
      fieldsOf.push(`${k}: repository(owner: $o${index}, name: $n${index}) { ...Repo ${inner} }`)
    })
    const query = withFragments(
      `query Cards(${declarations.join(", ")}) {\n${fieldsOf.join("\n")}\n}`,
    )
    const answer = await this.apps.client.graphql<Record<string, GqlAnswer | null>>(
      items[0]!.repository.host,
      credential,
      query,
      variables,
      signal,
    )
    const web = endpoints(items[0]!.repository.host).web
    for (const [index, given] of items.entries()) {
      let item = given
      const alias = `k${index}`
      const repo = answer.data?.[alias] ?? null
      // Only GitHub saying it does not exist is kept as a miss; any other error (SSO, a timeout,
      // a refusal) leaves the key unanswered and nothing kept. Errors without a path are the
      // whole query's.
      const errors = answer.errors.filter(
        (error) => error.path === undefined || error.path[0] === alias,
      )
      if (
        errors.some((error) => error.type !== "NOT_FOUND") ||
        (repo === null && !errors.some((error) => error.path?.length === 1))
      ) {
        if (errors.length > 0)
          this.host.log.warn("GitHub could not answer for a card", {
            error: errors.map((error) => error.type ?? error.message).join(", "),
          })
        continue
      }
      // The query goes by name: an answer about another repository (one that took the name
      // over) is never shown under this id. The old repository is closed until GitHub says more.
      const itemRepository = repo?.item?.repository.databaseId
      if (
        repo !== null &&
        (repo.databaseId !== item.repository.id ||
          (itemRepository !== undefined && itemRepository !== item.repository.id))
      ) {
        await this.repositories.lostName(item.repository.host, item.repository.id)
        continue
      }
      if (repo !== null) {
        const closed =
          repo.isPrivate || (repo.visibility !== undefined && repo.visibility !== "PUBLIC")
        if (closed !== item.repository.private) {
          await this.repositories.setPrivate(item.repository.host, item.repository.id, closed)
          item = { ...item, repository: { ...item.repository, private: closed } }
        }
      }
      const card = repo === null ? null : this.cardOf(item.target, repo, web)
      if (card === null && (item.target.ref.kind === "issue" || item.target.ref.kind === "pull")) {
        // Maybe it moved to another repository: REST answers with a redirect to where it is. It is
        // looked up there once; moved yet again meanwhile, it is left for the next look.
        if (await this.followMove(item, credential, signal)) {
          if (followed) continue
          const moved = await this.get(new Map([[item.key, item.target]]), signal, true)
          const content = moved.get(item.key)
          if (content !== undefined) result.set(item.key, content)
          continue
        }
      }
      await this.store(item.key, item.repository, item.number, card, started)
      result.set(item.key, { repository: item.repository, card, number: item.number })
    }
  }

  private cardOf(target: Target, repo: GqlAnswer, web: string): LinkCard | null {
    const ref = target.ref
    switch (ref.kind) {
      case "repo":
        return repositoryCard(repo)
      case "issue":
      case "pull":
        return repo.item === null || repo.item === undefined ? null : issueCard(repo.item)
      case "commit":
        return repo.commit?.__typename === "Commit" ? commitCard(repo, repo.commit) : null
      case "release":
        return repo.release === null || repo.release === undefined
          ? null
          : releaseCard(repo, repo.release)
      case "file": {
        const splits = fileSplits(ref.path)
        const at = splits.findIndex((_, index) => repo[`file${index}`]?.__typename === "Blob")
        const split = splits[at]
        return split === undefined
          ? null
          : fileCard(repo, split.ref, split.file, ref.path, ref.lines, web)
      }
      case "comment":
      case "review-comment":
        return null
    }
  }

  /** Records where a moved issue went; `false` when it did not move. */
  private async followMove(
    item: {
      readonly target: Target
      readonly repository: Repository
      readonly number: number | null
    },
    credential: Credential,
    signal: AbortSignal,
  ): Promise<boolean> {
    const api = endpoints(item.repository.host).api
    const reply = await this.apps.client.request(
      `${api}/repositories/${item.repository.id}/issues/${item.number}`,
      {
        credential,
        follow: false,
        signal,
      },
    )
    if (reply.status !== 301 || reply.location === null) return false
    // Followed only on the host's own API, as any redirect.
    const location = new URL(reply.location, api).href
    if (!withinApi(location, item.repository.host)) return false
    const moved = await this.apps.client.request(location, {
      credential,
      signal,
    })
    const body = moved.body as { number?: number; repository_url?: string } | null
    const to =
      /\/repositories\/(\d+)$/.exec(body?.repository_url ?? "") ??
      /\/repos\/([^/]+)\/([^/]+)$/.exec(body?.repository_url ?? "")
    if (
      moved.status !== 200 ||
      typeof body?.number !== "number" ||
      to === null ||
      (to.length === 3 && !isRepoName(to[1]!, to[2]!))
    )
      return false
    const repository =
      to.length === 2
        ? await this.repositories.find(item.repository.host, { id: Number(to[1]) }, signal)
        : await this.repositories.find(
            item.repository.host,
            { owner: to[1]!, name: to[2]! },
            signal,
          )
    if (
      repository === null ||
      (repository.id === item.repository.id && body.number === item.number)
    )
      return false
    await this.host.db.query(
      `insert into moved (host, repository, number, to_repository, to_number) values ($1, $2, $3, $4, $5)
       on conflict (host, repository, number) do update set to_repository = excluded.to_repository, to_number = excluded.to_number`,
      [item.repository.host, item.repository.id, item.number, repository.id, body.number],
    )
    return true
  }

  private async fetchComment(
    item: { key: string; target: Target; repository: Repository },
    credential: Credential,
    result: Map<string, Content>,
    signal: AbortSignal,
    started: Date,
  ) {
    const ref = item.target.ref
    if (ref.kind !== "comment" && ref.kind !== "review-comment") return
    const api = endpoints(item.repository.host).api
    const path = ref.kind === "comment" ? "issues/comments" : "pulls/comments"
    const reply = await this.apps.client.request(
      `${api}/repositories/${item.repository.id}/${path}/${ref.id}`,
      {
        credential,
        signal,
      },
    )
    const body = reply.body as {
      body?: string
      html_url?: string
      updated_at?: string
      user?: { login: string; avatar_url?: string } | null
      issue_url?: string
      pull_request_url?: string
    } | null
    let card: LinkCard | null = null
    let number: number | null = null
    if (reply.status === 200 && body !== null && typeof body.html_url === "string") {
      number = Number(
        /\/(\d+)$/.exec(body.issue_url ?? body.pull_request_url ?? "")?.[1] ?? Number.NaN,
      )
      const user = body.user ?? null
      card = {
        kind: TEXT.comment,
        icon: "message-square",
        title: firstLine(body.body ?? ""),
        subtitle: `${item.repository.owner}/${item.repository.name}${Number.isNaN(number) ? "" : ` #${number}`}`,
        url: body.html_url,
        people: people(
          user === null
            ? null
            : { login: user.login, ...(user.avatar_url ? { avatarUrl: user.avatar_url } : {}) },
        ),
        ...(body.updated_at === undefined ? {} : { updatedAt: body.updated_at }),
      }
      if (Number.isNaN(number)) number = null
    } else if (reply.status !== 404 && reply.status !== 403) {
      return
    }
    await this.store(item.key, item.repository, number, card, started)
    result.set(item.key, { repository: item.repository, card, number })
  }

  private async store(
    key: string,
    repository: Repository,
    number: number | null,
    card: LinkCard | null,
    started: Date,
  ) {
    await this.host.db.query(
      `insert into cards (key, host, repository, number, kind, card, missing, fetched_at, stale)
       values ($1, $2, $3, $4, $5, $6::text::jsonb, $7, $8, false)
       on conflict (key) do update set host = excluded.host, repository = excluded.repository,
         number = excluded.number, kind = excluded.kind, card = excluded.card,
         missing = excluded.missing, fetched_at = excluded.fetched_at,
         stale = coalesce(cards.marked_at > $9, false)`,
      [
        key,
        repository.host,
        repository.id,
        number,
        card === null ? "missing" : (KIND_BY_ICON[card.icon ?? ""] ?? "missing"),
        card === null ? null : JSON.stringify(card),
        card === null,
        new Date(this.now()),
        started,
      ],
    )
  }

  /**
   * Marks cards of a repository stale (all, those of some numbers, or of some kinds) and returns
   * their keys, so the host refetches them and tells open tabs.
   */
  async markStale(
    host: string,
    repository: number,
    only: { readonly numbers?: ReadonlyArray<number>; readonly kinds?: ReadonlyArray<string> } = {},
  ): Promise<ReadonlyArray<string>> {
    const rows = await this.host.db.query<{ key: string }>(
      `update cards set stale = true, marked_at = $5
       where host = $1 and repository = $2
         and ($3::int[] is null or number = any($3::int[]))
         and ($4::text[] is null or kind = any($4::text[]) or missing)
       returning key`,
      [host, repository, only.numbers ?? null, only.kinds ?? null, new Date(this.now())],
    )
    return rows.map((row) => row.key)
  }
}
