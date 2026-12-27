/** The assistant's API (`AiHttpApi`) and its handlers. */
import * as aiConversations from "@audit/application/ai/conversations"
import * as aiProposals from "@audit/application/ai/proposals"
import { runAiAction } from "@audit/application/ai/actions"
import type { AssistantRequirements } from "@audit/application/ai/feature"
import { AiHttpApi } from "@audit/contracts/ai/api"
import { type GroupHandlers, mountedApi } from "../contract/handlers.ts"
import type { ServerServices } from "../services.ts"
import { aiAdminHandlers } from "./ai-admin.ts"

/** What the assistant's handlers need: core's services and its own. */
export type AssistantServices = ServerServices | AssistantRequirements

const aiHandlers: GroupHandlers<"ai", AssistantServices, typeof AiHttpApi> = {
  status: () => aiConversations.aiStatus,
  conversations: () => aiConversations.listConversations,
  createConversation: ({ payload }) => aiConversations.createConversation.execute(payload),
  conversation: ({ params }) => aiConversations.conversationDetail(params.conversationId),
  deleteConversation: ({ params }) =>
    aiConversations.deleteConversation.execute({ conversationId: params.conversationId }),
  chat: ({ params, payload }) =>
    aiConversations.sendChat({ conversationId: params.conversationId, text: payload.text }),
  proposals: () => aiProposals.listProposals(null),
  approveProposal: ({ params }) =>
    aiProposals.approveProposal.execute({ proposalId: params.proposalId }),
  rejectProposal: ({ params }) =>
    aiProposals.rejectProposal.execute({ proposalId: params.proposalId }),
  preferences: () => aiConversations.aiPreferences,
  updatePreferences: ({ payload }) => aiConversations.updatePreferences.execute(payload),
  action: ({ payload }) => runAiAction(payload),
}

export const assistantApi = mountedApi<typeof AiHttpApi, AssistantServices>(AiHttpApi, {
  ai: aiHandlers,
  aiAdmin: aiAdminHandlers,
})
