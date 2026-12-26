/**
 * What a delivery changes. Payloads are not trusted for content or order: an event only says
 * which cards to fetch again and which answers about visibility to drop. Events of installations
 * not confirmed here are ignored.
 */
import type { ServerHost } from "@audit/component-sdk/server"
import type { Accounts } from "./accounts.ts"
import type { Apps } from "./apps.ts"
import type { Cards } from "./cards.ts"
import { type Credential, endpoints } from "./client.ts"
import type { Delivery } from "./deliveries.ts"
import type { Installations } from "./installations.ts"
import type { Repositories, RestRepository } from "./repositories.ts"
import type { Visibility } from "./visibility.ts"

export const LINK = "item"

/** Events after which anyone's access to the installation's repositories may differ. */
const ACCESS_EVENTS = new Set(["member", "membership", "organization", "team", "team_add"])

/**
 * Deliveries that can take access away: a failed one is retried until it is handled, never given
 * up, since nothing else would close what it closes.
 */
export const changesAccess = (event: string): boolean =>
  ACCESS_EVENTS.has(event) ||
  event === "repository" ||
  event === "public" ||
  event === "installation" ||
  event === "installation_repositories" ||
  event === "github_app_authorization"

/** Events about one issue or pull request, by the payload field naming it. */
const ITEM_EVENTS = new Set([
  "issues",
  "issue_comment",
  "pull_request",
  "pull_request_review",
  "pull_request_review_comment",
  "pull_request_review_thread",
])

/** Other events and the kinds of cards they make stale. */
const KIND_EVENTS: Readonly<Record<string, ReadonlyArray<string>>> = {
  check_suite: ["pull", "commit"],
  check_run: ["pull", "commit"],
  status: ["pull", "commit"],
  release: ["release"],
  push: ["commit", "file", "repo"],
}

/** Told when issues or pull requests of a repository may have changed (tracking listens). */
export type ItemsChanged = (
  host: string,
  repository: number,
  numbers: ReadonlyArray<number>,
  /** The job's: stops every request to GitHub the listener makes. */
  signal: AbortSignal,
) => Promise<void>

export class Events {
  private readonly listeners: Array<ItemsChanged> = []
  private readonly accessListeners: Array<(host: string) => Promise<void>> = []

  constructor(
    private readonly host: ServerHost,
    private readonly apps: Apps,
    private readonly accounts: Accounts,
    private readonly repositories: Repositories,
    private readonly installations: Installations,
    private readonly cards: Cards,
    private readonly visibility: Visibility,
  ) {}

  /** Handles one delivery; `signal` (the job's) stops every request to GitHub it makes. */
  async handle(delivery: Delivery, signal: AbortSignal): Promise<void> {
    const app = await this.apps.get(delivery.app)
    if (app === null) return
    const payload = delivery.payload as {
      action?: string
      installation?: { id?: number }
      repository?: { id?: number }
      sender?: { id?: number }
      issue?: { number?: number }
      pull_request?: { number?: number }
    }
    const installationId = payload.installation?.id
    if (delivery.event === "github_app_authorization" && payload.action === "revoked") {
      // The person revoked the app on GitHub: their tokens are dead, so forget the account.
      const account =
        typeof payload.sender?.id === "number"
          ? await this.accounts.byGitHubId(app.id, payload.sender.id)
          : null
      if (account !== null) await this.accounts.forgetRevoked(account.userId, app.id)
      return
    }
    // An app on an Enterprise host no longer configured asks GitHub for nothing.
    if (typeof installationId !== "number" || !this.apps.configured(app.host)) return
    if (delivery.event === "installation") {
      await this.installations.onEvent(app, payload.action ?? "", installationId, signal)
      return
    }
    const installation = await this.apps.installation(app.id, installationId)
    if (installation === null || !installation.confirmed) return
    if (delivery.event === "installation_repositories") {
      await this.repositories.syncInstallation(app.id, installationId, signal)
      await this.everyone(app.host)
      return
    }
    if (ACCESS_EVENTS.has(delivery.event)) {
      await this.everyone(app.host)
      return
    }
    const repositoryId = payload.repository?.id
    if (typeof repositoryId !== "number") return
    if (delivery.event === "repository" || delivery.event === "public") {
      await this.repositoryChanged(app.host, repositoryId, installationId, app.id, signal)
      return
    }
    if (ITEM_EVENTS.has(delivery.event)) {
      const number = payload.issue?.number ?? payload.pull_request?.number
      if (typeof number !== "number") return
      await this.itemsChanged(app.host, repositoryId, [number], signal)
      return
    }
    const kinds = KIND_EVENTS[delivery.event]
    if (kinds === undefined) return
    await this.stale(app.host, repositoryId, { kinds })
  }

  onItemsChanged(listener: ItemsChanged): void {
    this.listeners.push(listener)
  }

  /** Told when what people may see on a host may have changed. */
  onAccessChanged(listener: (host: string) => Promise<void>): void {
    this.accessListeners.push(listener)
  }

  /** Issues or pull requests changed: their cards are fetched again, and listeners told. */
  async itemsChanged(
    host: string,
    repository: number,
    numbers: ReadonlyArray<number>,
    signal: AbortSignal,
  ): Promise<void> {
    await this.stale(host, repository, { numbers })
    for (const listener of this.listeners) await listener(host, repository, numbers, signal)
  }

  /** Cards to fetch again; the host tells the tabs showing them. */
  async stale(
    host: string,
    repository: number,
    only: Parameters<Cards["markStale"]>[2] = {},
  ): Promise<void> {
    const keys = await this.cards.markStale(host, repository, only)
    if (keys.length > 0) await this.host.links.invalidate(LINK, keys)
  }

  /** Everyone's answers about a host's repositories go; the next look asks GitHub again. */
  async everyone(host: string): Promise<void> {
    await this.visibility.forget({ host })
    await this.host.links.invalidateViewer("*", LINK)
    for (const listener of this.accessListeners) await listener(host)
  }

  /**
   * A repository was renamed, transferred, made private or public, or deleted. It is closed and
   * everyone's answers about it go before GitHub is asked: when GitHub cannot answer now, the
   * delivery fails and is retried, and meanwhile nobody sees it through an answer from before.
   */
  async repositoryChanged(
    host: string,
    id: number,
    installation: number,
    app: string,
    signal: AbortSignal,
  ): Promise<void> {
    await this.close(host, id)
    // Its installation's token, or another in use on the host; with none, it stays closed.
    const reader = await this.apps.readerFor(host, { app, installation }, signal)
    if (reader === null) return
    await this.recheck(host, id, reader.credential, null, signal)
  }

  /**
   * Asks GitHub for a repository's metadata again and keeps what it says: still public, or now
   * private, renamed or gone. Throws when GitHub cannot answer.
   */
  async recheck(
    host: string,
    id: number,
    credential: Credential,
    etag: string | null,
    signal?: AbortSignal,
  ): Promise<void> {
    const reply = await this.apps.client.request(`${endpoints(host).api}/repositories/${id}`, {
      credential,
      etag,
      ...(signal === undefined ? {} : { signal }),
    })
    if (reply.status === 304) {
      await this.repositories.checked(host, id, etag)
      return
    }
    if (reply.status !== 200) {
      if (reply.status !== 404 && reply.status !== 403)
        throw new Error(`GitHub answered ${reply.status} for repository ${id}`)
      // Gone, or no installation here reads it any more: it stays closed.
      await this.close(host, id)
      await this.repositories.checked(host, id, null)
      return
    }
    const before = await this.repositories.byId(host, id)
    const now = await this.repositories.learn(host, reply.body as RestRepository)
    await this.repositories.checked(host, id, reply.etag)
    if (before?.private !== now.private || before.name !== now.name || before.owner !== now.owner) {
      await this.dropAnswers(host, id)
    }
  }

  private async close(host: string, id: number) {
    await this.repositories.setPrivate(host, id, true)
    await this.dropAnswers(host, id)
  }

  /** Everyone's answers and the cards of one repository go; open tabs ask again. */
  private async dropAnswers(host: string, id: number) {
    await this.visibility.forget({ host, repositories: [id] })
    const keys = await this.cards.markStale(host, id)
    if (keys.length > 0) {
      await this.host.links.invalidate(LINK, keys)
      await this.host.links.invalidateViewer("*", LINK, keys)
    }
    for (const listener of this.accessListeners) await listener(host)
  }
}
