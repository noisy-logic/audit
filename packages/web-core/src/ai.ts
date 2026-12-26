import { AiRpcs } from "@audit/contracts/ai/rpc"
import type { AiChatRpcInput } from "@audit/domain/ai/schema"
import type { AiChatStreamMessage } from "@audit/domain/ai/schema"
import type { AiConversationId } from "@audit/domain/ai/ids"
import { queryOptions } from "./query.ts"
import { Effect, Exit, Fiber, Stream } from "effect"
import { RpcClient } from "effect/rpc"
import { AiHttpApi } from "@audit/contracts/ai/api"
import { apiCaller } from "./api.ts"

/** Calls the assistant's own API (`AiHttpApi`). */
export const callAssistantApi = apiCaller(AiHttpApi)
import { ProtocolLive } from "./realtime/connection.ts"

export const aiKeys = {
  status: ["ai", "status"] as const,
  conversations: ["ai", "conversations"] as const,
  conversation: (conversationId: AiConversationId) =>
    ["ai", "conversations", conversationId] as const,
  proposals: ["ai", "proposals"] as const,
  preferences: ["ai", "preferences"] as const,
}

export const aiStatusQuery = queryOptions({
  queryKey: aiKeys.status,
  queryFn: () => callAssistantApi((api) => api.ai.status()),
})

export const aiConversationsQuery = queryOptions({
  queryKey: aiKeys.conversations,
  queryFn: () => callAssistantApi((api) => api.ai.conversations()),
})

export const aiConversationQuery = (conversationId: AiConversationId) =>
  queryOptions({
    queryKey: aiKeys.conversation(conversationId),
    queryFn: () => callAssistantApi((api) => api.ai.conversation({ params: { conversationId } })),
  })

export const aiProposalsQuery = queryOptions({
  queryKey: aiKeys.proposals,
  queryFn: () => callAssistantApi((api) => api.ai.proposals()),
})

export const aiPreferencesQuery = queryOptions({
  queryKey: aiKeys.preferences,
  queryFn: () => callAssistantApi((api) => api.ai.preferences()),
})

export interface AiChatStream {
  /** Closes the stream, which interrupts the turn on the server. */
  readonly stop: () => void
}

/**
 * Streams one assistant turn over the shared `/rpc` socket. `onEnd` runs once when the stream
 * finishes on its own; `failed` is true when the RPC stream itself errored. A `stop` call ends the
 * stream silently.
 */
export const streamAiChat = (
  input: AiChatRpcInput,
  handlers: {
    readonly onMessage: (message: AiChatStreamMessage) => void
    readonly onEnd: (failed: boolean) => void
  },
): AiChatStream => {
  const program = Effect.gen(function* () {
    const client = yield* RpcClient.make(AiRpcs)
    yield* client["ai.chat"](input).pipe(
      Stream.runForEach((message) => Effect.sync(() => handlers.onMessage(message))),
    )
  }).pipe(Effect.scoped, Effect.provide(ProtocolLive))

  const fiber = Effect.runFork(
    Effect.exit(program).pipe(
      Effect.flatMap((exit) => Effect.sync(() => handlers.onEnd(!Exit.isSuccess(exit)))),
    ),
  )
  return {
    stop: () => {
      Effect.runFork(Fiber.interrupt(fiber))
    },
  }
}
