/**
 * The link provider: addresses of issues, pull requests, repositories, commits, files (with line
 * ranges), releases and comments become keys; a key becomes a card for a person who may see it.
 * Whether they may is decided first, from what is known to be public and otherwise from the
 * person's own token, and only then is content fetched, from the shared cache. Every answer that
 * is not a card is the same whether the thing is private or does not exist. Anything that fails
 * is hidden and nothing about it is kept.
 */
import type {
  LinkCard,
  LinkProvider,
  LinkResolution,
  ServerHost,
} from "@audit/component-sdk/server"
import type { Accounts } from "./accounts.ts"
import type { Apps } from "./apps.ts"
import type { Cards } from "./cards.ts"
import { issueCard } from "./cards.ts"
import type { GqlIssue, GqlPull } from "./graphql.ts"
import { SEARCH } from "./graphql.ts"
import { formatKey, parseAddress, parseKey, repoPart, type RepoName, type Target } from "./keys.ts"
import type { Policy } from "./policy.ts"
import type { Repositories, Repository } from "./repositories.ts"
import type { Decision, Visibility } from "./visibility.ts"

const CONNECT_LABEL: Readonly<Record<string, string>> = {
  en: "Connect GitHub to see this",
  es: "Conecta GitHub para ver esto",
  "pt-BR": "Conecte o GitHub para ver isto",
}

/** Seconds a person's answer is reused by the host. Events drop it sooner. */
const MAX_AGE_WITH_EVENTS = 300
const MAX_AGE = 60

/** Looks up repositories not known here for people without an account, after answering them. */
export const LOOKUP_JOB = "lookup"

export interface Lookup {
  readonly host: string
  readonly repo: RepoName
  /** The key that asked, whose open tabs are told when the repository turns out public. */
  readonly key: string
}

export interface LinkDeps {
  readonly host: ServerHost
  readonly apps: Apps
  readonly accounts: Accounts
  readonly repositories: Repositories
  readonly cards: Cards
  readonly visibility: Visibility
  readonly policy: Policy
  readonly eventsReach: (repository: Repository | null) => Promise<boolean>
}

export const linkProvider = (deps: LinkDeps): LinkProvider => ({
  parse: (url) => {
    const target = parseAddress(url, deps.policy.hosts, (host, owner, name) =>
      deps.repositories.publicIdOf(host, owner, name),
    )
    return target === null ? null : formatKey(target)
  },

  resolve: async (keys, userId, signal) => {
    const person = await deps.host.people.get(userId)
    if (person === null) return {}
    const mayConnect = await deps.policy.mayConnect(person)
    // Per repository in this call; `public` is decided again if fetching finds it closed, and
    // `null` means it failed.
    const decided = new Map<string, Decision | null>()
    const decide = async (host: string, repo: RepoName): Promise<Decision | null> => {
      const id = "id" in repo ? repo.id : deps.repositories.idOf(host, repo.owner, repo.name)
      const ref = `${host}/${repoPart(id === undefined ? repo : { id })}`
      const earlier = decided.get(ref)
      if (earlier !== undefined) return earlier
      let decision: Decision | null
      try {
        decision = await deps.visibility.decide(userId, host, repo, signal)
      } catch (error) {
        deps.host.log.warn("Checking what a person may see on GitHub failed", {
          error: String(error),
        })
        decision = null
      }
      decided.set(ref, decision)
      return decision
    }
    // The host keeps an answer no longer than the person's answer underneath still holds.
    const maxAgeSeconds = async (repository: Repository | null, until: number | null) => {
      const longest = (await deps.eventsReach(repository)) ? MAX_AGE_WITH_EVENTS : MAX_AGE
      return until === null
        ? longest
        : Math.max(0, Math.min(longest, Math.floor((until - Date.now()) / 1000)))
    }
    // Private, missing, or not known here: the same answer, with nothing naming the repository.
    const notShown = async (
      decision: Decision,
      host: string,
      repository: Repository | null,
    ): Promise<LinkResolution> =>
      decision.seen === "connect" && mayConnect
        ? {
            state: "connect",
            label: CONNECT_LABEL[person.locale] ?? CONNECT_LABEL.en!,
            path: `/connect?host=${encodeURIComponent(host)}`,
          }
        : { state: "hidden", maxAgeSeconds: await maxAgeSeconds(repository, decision.until) }
    const answers: Record<string, LinkResolution> = {}
    const allowed = new Map<string, Target>()
    for (const key of keys) {
      const target = parseKey(key)
      if (target === null || !deps.policy.hosts.has(target.host)) continue
      const decision = await decide(target.host, target.repo)
      if (decision === null) continue
      if (decision.seen === "visible" || decision.seen === "public") {
        allowed.set(key, target)
        continue
      }
      answers[key] = await notShown(decision, target.host, null)
      if (decision.seen === "connect") {
        // A public repository nobody here knew yet shows once looked up, behind the answer.
        const lookup: Lookup = { host: target.host, repo: target.repo, key }
        await deps.host.jobs.enqueue(LOOKUP_JOB, lookup, {
          singletonKey: `${LOOKUP_JOB}:${target.host}/${repoPart(target.repo)}`,
        })
      }
    }
    for (const [key, content] of await deps.cards.get(allowed, signal)) {
      const repository = content.repository
      if (content.card === null) {
        answers[key] = { state: "hidden", maxAgeSeconds: await maxAgeSeconds(repository, null) }
        continue
      }
      // Moved to another repository, or found closed while fetching: decided where it is now.
      let decision = await decide(repository.host, repository)
      if (decision?.seen === "public" && repository.private !== false) {
        decided.delete(`${repository.host}/@${repository.id}`)
        decision = await decide(repository.host, repository)
      }
      if (decision === null) continue
      answers[key] =
        decision.seen === "visible" || decision.seen === "public"
          ? {
              state: "visible",
              card: content.card,
              resource: `${repository.host}/@${repository.id}`,
              maxAgeSeconds: await maxAgeSeconds(repository, decision.until),
            }
          : await notShown(decision, repository.host, repository)
    }
    return answers
  },

  /**
   * Issues and pull requests matching `query` that the person's own token finds on the accounts
   * of the installations confirmed here. Nothing of the results is stored.
   */
  search: async (userId, query, limit, signal) => {
    const results: Array<{ url: string; card: LinkCard }> = []
    const words = query.replace(/[^\p{L}\p{N}\s#._-]/gu, " ").trim()
    for (const app of await deps.apps.list()) {
      if (results.length >= limit || !deps.policy.hosts.has(app.host)) continue
      const owners: Array<string> = []
      for (const installation of await deps.apps.installations(app.id)) {
        if (
          installation.confirmed &&
          !installation.suspended &&
          (await deps.policy.ownerAllowed(installation.accountLogin))
        ) {
          owners.push(
            `${installation.accountType === "Organization" ? "org" : "user"}:${installation.accountLogin}`,
          )
        }
      }
      if (owners.length === 0) continue
      const credential = await deps.accounts.credential(userId, app, signal)
      if (credential === null) continue
      const answer = await deps.apps.client.graphql<{
        search: { nodes: ReadonlyArray<GqlIssue | GqlPull | { readonly __typename?: undefined }> }
      }>(
        app.host,
        credential,
        SEARCH,
        { q: `${words} in:title ${owners.join(" ")}`.trim(), n: Math.min(limit, 20) },
        signal,
        ["graphql", "search"],
      )
      for (const node of answer.data?.search.nodes ?? []) {
        // Empty nodes are results of other types, or ones the token may not read.
        if (node.__typename === undefined || results.length >= limit) continue
        results.push({ url: node.url, card: issueCard(node) })
      }
    }
    return results
  },
})
