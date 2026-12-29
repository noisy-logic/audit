/**
 * The assistant's routes under `/api/components/assistant`, for signed-in members. A person's own:
 * whether there is AI for them (`/availability`), their preferences, conversations, a streamed
 * turn, their proposals and their doc upkeep. A project's weekly digest, for those who may change
 * its settings. The workspace's, for those holding `assistant:configure`: settings, providers and
 * their connection test, usage, and embedding everything again.
 */
import type { ComponentUserRequest, ServerHost } from "@audit/component-sdk/server"
import { Schema } from "effect"
import type { Access } from "./access.ts"
import { ActionInput, type Actions } from "./actions.ts"
import type { Chat } from "./chat.ts"
import {
  type Config,
  PreferencesInput,
  privateRefusal,
  ProviderInput,
  ProviderPatch,
  SettingsInput,
} from "./config.ts"
import type { Conversations } from "./conversations.ts"
import type { Digests } from "./digests.ts"
import { body, forbidden, guarded, invalid, json, messageOf } from "./http.ts"
import type { Models } from "./models.ts"
import type { Proposals, ProposalStatus } from "./proposals.ts"
import type { Toolbox } from "./toolbox.ts"
import type { Upkeep } from "./upkeep.ts"

const Switch = Schema.Struct({ enabled: Schema.Boolean })

const DigestInput = Schema.Struct({
  enabled: Schema.Boolean,
  channelId: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(64))),
})

const ConversationInput = Schema.Struct({
  title: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
  contextEntityId: Schema.optionalKey(Schema.String),
})

/** What the person has open and keeps in the turn's context: a few items, each named. */
const OpenItem = Schema.Struct({
  kind: Schema.String.check(Schema.isMaxLength(40)),
  id: Schema.String.check(Schema.isMaxLength(64)),
  title: Schema.String.check(Schema.isMaxLength(300)),
})

const TurnContext = Schema.optionalKey(Schema.Array(OpenItem).check(Schema.isMaxLength(10)))
const ChatInput = Schema.Struct({
  text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(8000)),
  context: TurnContext,
})
const RetryInput = Schema.Struct({ context: TurnContext })

/** The latest request to embed everything again, as the admin's maintenance page shows it. */
export interface ReembedStatus {
  readonly state: "idle" | "queued" | "done"
  readonly requestedAt: Date | null
  readonly completedAt: Date | null
  /** Items the latest run queued. */
  readonly count: number | null
  /** Passages still waiting for their vector. */
  readonly waiting: number
}

const STATUSES: ReadonlyArray<string> = ["pending", "approved", "rejected", "expired", "failed"]

export interface RouteDeps {
  readonly host: ServerHost
  readonly config: Config
  readonly access: Access
  readonly models: Models
  readonly conversations: Conversations
  readonly proposals: Proposals
  readonly chat: Chat
  readonly actions: Actions
  readonly digests: Digests
  readonly upkeep: Upkeep
  readonly toolbox: Toolbox
  /** Tells open tabs that whether AI is there changed: for everyone, or one person. */
  readonly announce: (userId?: string) => Promise<void>
  /** Embedding everything again: asking for it, and how the latest request went. */
  readonly reembed: {
    readonly request: () => Promise<void>
    readonly status: () => Promise<ReembedStatus>
  }
}

export const assistantRoutes = (deps: RouteDeps) => {
  const { host, config, access, models, conversations, proposals, chat, announce } = deps
  const route = (
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    path: string,
    handler: (request: ComponentUserRequest) => Promise<Response>,
  ) => host.http.route(method, path, guarded(host.log, handler))

  /** Routes of the workspace's configuration: `assistant:configure` only. */
  const configure = (
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    path: string,
    handler: (request: ComponentUserRequest) => Promise<Response>,
  ) =>
    route(method, path, async (request) => {
      if (!(await host.people.holds(request.user.id, "configure"))) {
        throw forbidden("Configuring AI needs the Configure AI permission")
      }
      return handler(request)
    })

  route("GET", "/availability", async ({ user }) => json(await access.availability(user.id)))

  route("GET", "/preferences", async ({ user }) => json(await config.preferences(user.id)))
  route("PATCH", "/preferences", async ({ request, user }) => {
    const input = await body(request, PreferencesInput)
    if (input.generativeUi === true && !(await config.settings()).generativeUi) {
      throw forbidden("Generated interfaces are off for this workspace")
    }
    // Only a low-risk tool may act without asking.
    if (input.autoApproveTools !== undefined) {
      const allowed = new Set(
        (await deps.toolbox.list()).flatMap((tool) => (tool.autoApprovable ? [tool.fullName] : [])),
      )
      const refused = input.autoApproveTools.find((name) => !allowed.has(name))
      if (refused !== undefined) throw invalid(`${refused} cannot run without asking`)
    }
    const saved = await config.savePreferences(user.id, input)
    await announce(user.id)
    return json(saved)
  })

  route("GET", "/conversations", async ({ user }) => json(await conversations.list(user.id)))
  // The person's other windows follow their conversations and proposals.
  const changed = (userId: string, topic: "conversations" | "proposals", data?: unknown) =>
    host.realtime.publish({ to: "user", userId }, topic, data)

  route("POST", "/conversations", async ({ request, user }) => {
    await access.allow(user.id, "assistant")
    const created = await conversations.create(user.id, await body(request, ConversationInput))
    await changed(user.id, "conversations", { conversationId: created.id })
    return json(created, 201)
  })
  route("GET", "/conversations/:conversationId", async ({ params, user }) => {
    const conversation = await conversations.own(user.id, params.conversationId ?? "")
    const plain = !(await access.availability(user.id)).generativeUi
    return json({
      conversation,
      messages: await conversations.visible(
        user.id,
        await conversations.messages(conversation.id),
        plain,
      ),
    })
  })
  route("DELETE", "/conversations/:conversationId", async ({ params, user }) => {
    await conversations.remove(user.id, params.conversationId ?? "")
    await changed(user.id, "conversations", {
      conversationId: params.conversationId,
      deleted: true,
    })
    return new Response(null, { status: 204 })
  })
  const streamed = (stream: ReadableStream<Uint8Array>) =>
    new Response(stream, {
      headers: { "content-type": "text/event-stream", "cache-control": "no-store" },
    })
  route("POST", "/conversations/:conversationId/messages", async (request) => {
    const { text, context } = await body(request.request, ChatInput)
    return streamed(
      await chat.turn(request, request.params.conversationId ?? "", { text }, context ?? []),
    )
  })
  // The last question answered again, in place of the answer it got.
  route("POST", "/conversations/:conversationId/messages/:messageId/retry", async (request) => {
    const { context } = await body(request.request, RetryInput)
    return streamed(
      await chat.turn(
        request,
        request.params.conversationId ?? "",
        { retry: request.params.messageId ?? "" },
        context ?? [],
      ),
    )
  })

  route("POST", "/actions", async ({ request, person, user }) =>
    json(await deps.actions.run(person, user.locale, await body(request, ActionInput))),
  )

  route("GET", "/upkeep", async ({ user }) => json({ enabled: await deps.upkeep.enabled(user.id) }))
  route("PUT", "/upkeep", async ({ request, person, user }) => {
    const { enabled } = await body(request, Switch)
    if (enabled) await access.allow(user.id, "doc_upkeep")
    return json({ enabled: await deps.upkeep.set(person, enabled) })
  })

  route("GET", "/projects/:projectId/digest", async ({ params, user }) =>
    json(await deps.digests.get(user.id, params.projectId ?? "")),
  )
  route("PUT", "/projects/:projectId/digest", async ({ params, request, person, user }) => {
    const input = await body(request, DigestInput)
    if (input.enabled) await access.allow(user.id, "summaries")
    return json(await deps.digests.set(person, params.projectId ?? "", input))
  })

  route("GET", "/proposals", async ({ query, user }) => {
    const status = query.get("status")
    return json(
      await proposals.list(user.id, {
        status: status !== null && STATUSES.includes(status) ? (status as ProposalStatus) : null,
        conversationId: query.get("conversationId"),
      }),
    )
  })
  route("POST", "/proposals/:proposalId/accept", async ({ params, person }) => {
    const accepted = await proposals.accept(person, params.proposalId ?? "")
    await changed(person.userId, "proposals")
    return json(accepted)
  })
  route("POST", "/proposals/:proposalId/reject", async ({ params, user }) => {
    const rejected = await proposals.reject(user.id, params.proposalId ?? "")
    await changed(user.id, "proposals")
    return json(rejected)
  })

  configure("GET", "/admin/settings", async () => json(await config.settings()))
  configure("PUT", "/admin/settings", async ({ request }) => {
    const saved = await config.saveSettings(await body(request, SettingsInput))
    await announce()
    return json(saved)
  })
  configure("GET", "/admin/providers", async () => json(await config.providers()))
  configure("POST", "/admin/providers", async ({ request }) => {
    const created = await config.createProvider(await body(request, ProviderInput))
    await announce()
    return json(created, 201)
  })
  configure("PATCH", "/admin/providers/:providerId", async ({ params, request }) => {
    const updated = await config.updateProvider(
      params.providerId ?? "",
      await body(request, ProviderPatch),
    )
    await announce()
    return json(updated)
  })
  configure("DELETE", "/admin/providers/:providerId", async ({ params }) => {
    await config.deleteProvider(params.providerId ?? "")
    await announce()
    return new Response(null, { status: 204 })
  })
  configure("POST", "/admin/providers/:providerId/test", async ({ params, user }) => {
    const provider = await config.providerConfig(params.providerId ?? "")
    if (provider === null) return json({ error: { code: "not_found", message: "Not found" } }, 404)
    const refusal = await privateRefusal(host.net, provider.baseUrl ?? "")
    if (refusal !== null) {
      await config.recordTest(provider.id, false, refusal)
      return json({ ok: false, message: refusal, latencyMs: 0 })
    }
    const started = performance.now()
    const usage = await access.reserve({
      userId: user.id,
      providerId: provider.id,
      feature: "connection_test",
      model: provider.chatModel,
      estimate: 8,
    })
    try {
      const answer = await models.generate(provider, "Reply with the single word OK.")
      await usage.settle(answer)
      await config.recordTest(provider.id, true, null)
      return json({
        ok: true,
        message: answer.text.trim().slice(0, 200) || "Connected",
        latencyMs: Math.round(performance.now() - started),
      })
    } catch (error) {
      await usage.settle({ inputTokens: 0, outputTokens: 0 })
      const message = messageOf(error)
      await config.recordTest(provider.id, false, message)
      return json({ ok: false, message, latencyMs: 0 })
    }
  })
  configure("GET", "/admin/usage", async ({ query }) => {
    const month = query.get("month") ?? new Date().toISOString().slice(0, 7)
    if (!/^\d{4}-\d{2}$/.test(month)) {
      return json({ error: { code: "invalid", message: "month is YYYY-MM" } }, 400)
    }
    const from = new Date(`${month}-01T00:00:00Z`)
    const to = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 1))
    const group = (column: string) =>
      host.db.query<{ key: string | null; calls: number; input: number; output: number }>(
        `select ${column}::text as key, count(*)::int as calls,
           coalesce(sum(input_tokens), 0)::int as input, coalesce(sum(output_tokens), 0)::int as output
         from ai_usage where created_at >= $1 and created_at < $2 group by 1 order by 1`,
        [from, to],
      )
    // People by name, as the admin reads them; one deleted since is named by nothing.
    const byPerson = await Promise.all(
      (await group("user_id")).map(async (row) => ({
        ...row,
        key: row.key === null ? null : ((await host.people.get(row.key))?.name ?? row.key),
      })),
    )
    return json({
      month,
      byFeature: await group("feature"),
      byPerson,
      byProvider: await group("provider_id"),
    })
  })
  configure("GET", "/admin/reembed", async () => json(await deps.reembed.status()))
  configure("POST", "/admin/reembed", async () => {
    await deps.reembed.request()
    return json({ queued: true })
  })
}
