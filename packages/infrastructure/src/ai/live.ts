/**
 * The assistant's adapters: its tables, and the provider models and connection checks over the
 * server's outbound HTTP client, under its endpoint policy. Registered with the feature.
 */
import { Layer } from "effect"
import { AiConfigStoreLive } from "../persistence/ai/config.ts"
import { AiConversationStoreLive } from "../persistence/ai/conversations.ts"
import { AiIndexStoreLive } from "../persistence/ai/index-store.ts"
import { AiProposalStoreLive } from "../persistence/ai/proposals.ts"
import { AiReadsLive } from "../persistence/ai/reads.ts"
import { AiUpkeepStoreLive } from "../persistence/ai/upkeep.ts"
import { AiUsageStoreLive } from "../persistence/ai/usage.ts"
import { aiProviderGatewayLayer } from "./gateway.ts"
import { liveAiModels } from "./models.ts"
import { aiEndpointPolicyLayer } from "./policy.ts"

/** The assistant's tables. */
export const AssistantStoresLive = Layer.mergeAll(
  AiConfigStoreLive,
  AiUsageStoreLive,
  AiConversationStoreLive,
  AiProposalStoreLive,
  AiIndexStoreLive,
  AiUpkeepStoreLive,
  AiReadsLive,
)

/** Models and connection checks over the ambient `HttpClient`, under the endpoint policy. */
export const assistantModelsLive = Layer.mergeAll(liveAiModels, aiProviderGatewayLayer).pipe(
  Layer.provide(aiEndpointPolicyLayer),
)
