import { Schema } from "effect"
import { Uuid } from "../ids.ts"

export const AiProviderId = Uuid.pipe(Schema.brand("AiProviderId"))
export type AiProviderId = typeof AiProviderId.Type
export const AiConversationId = Uuid.pipe(Schema.brand("AiConversationId"))
export type AiConversationId = typeof AiConversationId.Type
export const AiMessageId = Uuid.pipe(Schema.brand("AiMessageId"))
export type AiMessageId = typeof AiMessageId.Type
export const AiProposalId = Uuid.pipe(Schema.brand("AiProposalId"))
export type AiProposalId = typeof AiProposalId.Type
