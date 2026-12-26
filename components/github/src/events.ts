/**
 * What a delivery changes. Payloads are not trusted for content or order: an event only says
 * which cards to fetch again and which answers about visibility to drop. Events of installations
 * not confirmed here are ignored.
 */
import type { ServerHost } from "@audit/component-sdk/server"
import type { Accounts } from "./accounts.ts"
import type { Apps } from "./apps.ts"
import type { Cards } from "./cards.ts"
import { endpoints } from "./client.ts"
import type { Delivery } from "./deliveries.ts"
import type { Installations } from "./installations.ts"
import type { Repositories, RestRepository } from "./repositories.ts"
import type { Visibility } from "./visibility.ts"

export const LINK = "item"

/** Events after which anyone's access to the installation's repositories may differ. */
const ACCESS_EVENTS = new Set(["member", "membership", "organization", "team", "team_add"])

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

export class Events {
  constructor(
    private readonly host: ServerHost,
    private readonly apps: Apps,
    private readonly accounts: Accounts,
    private readonly repositories: Repositories,
    private readonly installations: Installations,
    private readonly cards: Cards,
    private readonly visibility: Visibility,
  ) {}

  async handle(delivery: Delivery): Promise<void> {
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
    if (typeof installationId !== "number") return
    if (delivery.event === "installation") {
      await this.installations.onEvent(app, payload.action ?? "", installationId)
      return
    }
    const installation = await this.apps.installation(app.id, installationId)
    if (installation === null || !installation.confirmed) return
    if (delivery.event === "installation_repositories") {
      await this.repositories.syncInstallation(app.id, installationId)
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
      await this.repositoryChanged(app.host, repositoryId, installationId, app.id)
      return
    }
    if (ITEM_EVENTS.has(delivery.event)) {
      const number = payload.issue?.number ?? payload.pull_request?.number
      if (typeof number !== "number") return
      await this.stale(app.host, repositoryId, { numbers: [number] })
      return
    }
    const kinds = KIND_EVENTS[delivery.event]
    if (kinds === undefined) return
    await this.stale(app.host, repositoryId, { kinds })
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
  }

  /** A repository was renamed, transferred, made private or public, or deleted. */
  async repositoryChanged(
    host: string,
    id: number,
    installation: number,
    app: string,
  ): Promise<void> {
    const found = await this.apps.get(app)
    if (found === null) return
    const reply = await this.apps.client.request(`${endpoints(host).api}/repositories/${id}`, {
      credential: await this.apps.installationCredential(found, installation),
    })
    if (reply.status === 200) await this.repositories.learn(host, reply.body as RestRepository)
    else
      await this.host.db.query(
        "update repositories set private = true where host = $1 and id = $2",
        [host, id],
      )
    await this.visibility.forget({ host, repositories: [id] })
    const keys = await this.cards.markStale(host, id)
    if (keys.length > 0) {
      await this.host.links.invalidate(LINK, keys)
      await this.host.links.invalidateViewer("*", LINK, keys)
    }
  }
}
