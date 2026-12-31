/**
 * The assistant component's server: its routes, its tools and those other components offer
 * (`assistant.tools`), the index kept in step with core's (`ItemsIndexed`, purges included), its
 * ranking for core's search, its jobs and the person's export. Everything it reaches of Audit goes
 * through `host`; it writes as `person.assistant()`, and only what the person accepted. Weekly
 * digests and doc upkeep run as the person who turned them on, through their delegation.
 */
import type { ComponentServer, ServerHost } from "@audit/component-sdk/server"
import { serviceRef } from "@audit/component-sdk/server"
import { createAccess } from "./access.ts"
import { createActions } from "./actions.ts"
import { createChat } from "./chat.ts"
import { createConfig } from "./config.ts"
import { createConnect } from "./connect.ts"
import { createConversations } from "./conversations.ts"
import { createDigests, DIGEST_JOB } from "./digests.ts"
import { createModels, type Models } from "./models.ts"
import { createProposals } from "./proposals.ts"
import { createRetrieval } from "./retrieval.ts"
import { assistantRoutes } from "./routes.ts"
import { createToolbox } from "./toolbox.ts"
import { ASSISTANT_TOOLS_VERSION, type AssistantAvailability } from "./tools.ts"
import { createUpkeep, UPKEEP_JOB } from "./upkeep.ts"
import { internalTools, workspaceTools } from "./workspace-tools.ts"

export interface AssistantOptions {
  /** Stands in for the providers' models (tests); the real ones go through `host.net.fetch`. */
  readonly models?: (host: ServerHost) => Models
}

const EMBED_JOB = "embed"
const REEMBED_JOB = "reembed"

/** A job's string field. */
const fieldOf = (data: unknown, field: string): string | undefined => {
  const value =
    typeof data === "object" && data !== null ? (data as Record<string, unknown>)[field] : undefined
  return typeof value === "string" ? value : undefined
}

const itemIdsOf = (data: unknown): ReadonlyArray<string> =>
  typeof data === "object" &&
  data !== null &&
  "itemIds" in data &&
  Array.isArray(data.itemIds) &&
  data.itemIds.every((id) => typeof id === "string")
    ? (data.itemIds as ReadonlyArray<string>)
    : []

export const createAssistantServer = (options: AssistantOptions = {}): ComponentServer => ({
  register: (host: ServerHost) => {
    const config = createConfig(host)
    const access = createAccess(host, config)
    const models = (options.models ?? createModels)(host)
    const conversations = createConversations(host)
    const queue = {
      embed: (itemIds: ReadonlyArray<string>, options: { readonly textOnly?: boolean } = {}) =>
        host.jobs.enqueue(EMBED_JOB, {
          itemIds: [...itemIds],
          textOnly: options.textOnly === true,
        }),
    }
    const retrieval = createRetrieval(host, config, access, models, queue)
    const toolbox = createToolbox(host, workspaceTools(host, retrieval), internalTools(host))
    const proposals = createProposals(
      host,
      access,
      toolbox,
      async (userId) => (await config.preferences(userId)).autoApproveTools,
    )
    const connect = createConnect({ host, config, access, models, toolbox })
    const chat = createChat({ host, access, models, conversations, proposals, toolbox })
    const actions = createActions({ host, access, models, conversations, proposals, toolbox })
    const digests = createDigests({ host, access, models })
    const upkeep = createUpkeep({ host, access, models, conversations, proposals, toolbox })

    /** Whether AI is there changed: for everyone, or for one person. */
    const announce = (userId?: string) =>
      host.realtime.publish(
        userId === undefined ? { to: "workspace" } : { to: "user", userId },
        "availability",
      )

    assistantRoutes({
      host,
      config,
      access,
      connect,
      conversations,
      proposals,
      chat,
      actions,
      digests,
      upkeep,
      toolbox,
      announce,
      reembed: {
        request: async () => {
          await host.db.query(
            `insert into ai_reembeds (id, requested_at) values (1, now())
             on conflict (id) do update set requested_at = now(), completed_at = null,
               queued = null`,
          )
          await host.jobs.enqueue(REEMBED_JOB, {}, { singletonKey: REEMBED_JOB })
        },
        status: async () => {
          const [row] = await host.db.query<{
            requested_at: Date
            completed_at: Date | null
            queued: number | null
          }>("select requested_at, completed_at, queued from ai_reembeds where id = 1")
          // Passages without a vector while search by meaning has a model: those it misses.
          const settings = await config.settings()
          const embedding =
            settings.enabled &&
            settings.features.semantic_search &&
            settings.embeddingProviderId !== null
          const [waiting] = embedding
            ? await host.db.query<{ count: number }>(
                "select count(*)::int as count from embeddings where vector is null",
              )
            : [{ count: 0 }]
          return {
            state: row === undefined ? "idle" : row.completed_at === null ? "queued" : "done",
            requestedAt: row?.requested_at ?? null,
            completedAt: row?.completed_at ?? null,
            count: row?.queued ?? null,
            waiting: waiting?.count ?? 0,
          }
        },
      },
    })

    // The assistant's own side of its extension point: other components ask whether to show AI.
    host.services.provide(
      serviceRef<AssistantAvailability>("assistant.tools", ASSISTANT_TOOLS_VERSION),
      { available: async (userId) => (await access.availability(userId)).available },
    )

    // Whether there is AI for the person, in the interface's one answer at start
    // (`GET /api/components`), as `GET /api/components/assistant/availability` answers it.
    host.http.availability((userId) => access.availability(userId))

    host.search.rank((input) => retrieval.rank(input))

    // Core's index changed: read those items again, or forget what was purged for good. A
    // reindex rebuilt core's derived text from the same sources (at an upgrade, an admin's
    // rebuild): the passages follow it, and one whose text changed waits for its vector until the
    // item changes again or an admin embeds everything again; no provider is asked meanwhile.
    // Search by meaning misses those passages until then: the log says so, and the reembed
    // status counts them (`waiting`).
    host.events.on(
      "ItemsIndexed",
      async (event) => {
        const ids = event.data.items.map((item) => item.id as string)
        if (event.data.reason === "purged") await retrieval.forget(ids)
        else await queue.embed(ids, { textOnly: event.data.reason === "reindex" })
      },
      { durable: true },
    )
    host.jobs.handle(EMBED_JOB, async (data) => {
      const unembedded = await retrieval.index(itemIdsOf(data), {
        embed: !(
          typeof data === "object" &&
          data !== null &&
          "textOnly" in data &&
          data.textOnly === true
        ),
      })
      if (unembedded > 0) {
        host.log.warn(
          `${unembedded} passage(s) changed when the search text was rebuilt and wait for their vector: search by meaning misses them until an admin embeds everything again (Assistant admin, Embed everything again; or audit component assistant reembed)`,
        )
      }
    })
    host.jobs.handle(REEMBED_JOB, async () => {
      const queued = await retrieval.rebuild()
      await host.db.query("update ai_reembeds set completed_at = now(), queued = $1 where id = 1", [
        queued,
      ])
    })

    // A role changed: whether AI is there may have changed for those people.
    host.events.on("MembersChanged", (event) => announce(event.data.userId))
    host.events.on("RolesChanged", async (event) => {
      for (const userId of event.data.userIds) await announce(userId)
    })

    host.jobs.handle("retention", async () => {
      const days = (await config.settings()).conversationRetentionDays
      const purged = await conversations.purgeIdle(days)
      if (purged > 0) host.log.info(`Purged ${purged} idle conversation(s)`)
    })
    host.jobs.handle("proposal_expire", async () => {
      await proposals.expire()
    })

    // The weekly run queues one job per project, so one project's model call never holds up
    // another's.
    host.jobs.handle(DIGEST_JOB, async (data) => {
      const projectId = fieldOf(data, "projectId")
      if (projectId === undefined) await digests.enqueueAll()
      else await digests.post(projectId)
    })

    // A task or message a doc links to changed: its doc is reviewed once things are quiet.
    for (const type of ["TaskChanged", "MessageChanged"] as const) {
      host.events.on(
        type,
        async (event) => {
          if (event.entityId !== null) await upkeep.schedule(event.entityId)
        },
        { durable: true },
      )
    }
    host.jobs.handle(UPKEEP_JOB, async (data) => {
      const docId = fieldOf(data, "docId")
      const userId = fieldOf(data, "userId")
      if (docId !== undefined && userId !== undefined) await upkeep.review(docId, userId)
    })

    host.delegations.onRevoked(async ({ delegationId }) => {
      await digests.revoked(delegationId)
      await upkeep.revoked(delegationId)
    })

    host.people.exports(async (userId) => ({
      aiConversations: await conversations.exportFor(userId),
    }))

    host.cli.command("reembed", async (_args, io) => {
      const queued = await retrieval.rebuild()
      io.print(`Queued ${queued} item(s) for embedding; the running server processes them.`)
    })
  },
})
