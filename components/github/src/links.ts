/**
 * The link provider: addresses of issues, pull requests, repositories, commits, files (with line
 * ranges), releases and comments become keys; a key becomes a card for a person who may see it.
 * Content comes from the shared cache, the decision from the person's own access; anything that
 * fails is hidden and nothing about it is kept.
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
import { formatKey, parseAddress, parseKey, type Target } from "./keys.ts"
import type { Policy } from "./policy.ts"
import type { Repositories } from "./repositories.ts"
import type { Seen, Visibility } from "./visibility.ts"

const CONNECT_LABEL: Readonly<Record<string, string>> = {
  en: "Connect GitHub to see this",
  es: "Conecta GitHub para ver esto",
  "pt-BR": "Conecte o GitHub para ver isto",
}

/** Seconds a person's answer is reused by the host. Events drop it sooner. */
const MAX_AGE_WITH_EVENTS = 300
const MAX_AGE = 60

export interface LinkDeps {
  readonly host: ServerHost
  readonly apps: Apps
  readonly accounts: Accounts
  readonly repositories: Repositories
  readonly cards: Cards
  readonly visibility: Visibility
  readonly policy: Policy
  readonly eventsFlow: (host: string) => Promise<boolean>
}

export const linkProvider = (deps: LinkDeps): LinkProvider => ({
  parse: (url) => {
    const target = parseAddress(url, deps.policy.hosts, (host, owner, name) =>
      deps.repositories.idOf(host, owner, name),
    )
    return target === null ? null : formatKey(target)
  },

  resolve: async (keys, userId, signal) => {
    const targets = new Map<string, Target>()
    for (const key of keys) {
      const target = parseKey(key)
      if (target !== null && deps.policy.hosts.has(target.host)) targets.set(key, target)
    }
    const contents = await deps.cards.get(targets, signal)
    const person = await deps.host.people.get(userId)
    if (person === null) return {}
    const mayConnect = await deps.policy.mayConnect(person)
    const seen = new Map<string, Seen | null>()
    const answers: Record<string, LinkResolution> = {}
    for (const [key, content] of contents) {
      const repository = content.repository
      const resource = `${repository.host}/@${repository.id}`
      if (content.card === null) {
        // Nothing by that address: hidden, without marking the repository for this person.
        answers[key] = { state: "hidden", maxAgeSeconds: MAX_AGE }
        continue
      }
      if (!seen.has(resource)) {
        try {
          seen.set(resource, await deps.visibility.of(userId, repository, signal))
        } catch (error) {
          deps.host.log.warn("Checking what a person may see on GitHub failed", {
            error: String(error),
          })
          seen.set(resource, null)
        }
      }
      const answer = seen.get(resource)
      if (answer === null || answer === undefined) continue
      const maxAgeSeconds = (await deps.eventsFlow(repository.host)) ? MAX_AGE_WITH_EVENTS : MAX_AGE
      if (answer === "visible") {
        answers[key] = { state: "visible", card: content.card, resource, maxAgeSeconds }
      } else if (answer === "connect" && mayConnect) {
        answers[key] = {
          state: "connect",
          label: CONNECT_LABEL[person.locale] ?? CONNECT_LABEL.en!,
          path: `/connect?host=${encodeURIComponent(repository.host)}`,
        }
      } else {
        answers[key] = { state: "hidden", resource, maxAgeSeconds }
      }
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
