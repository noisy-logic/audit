/**
 * The assistant as a built-in feature: everything core asks of it, in one place, as a component's
 * manifest and `register` would say it. It ranks search hits by meaning, keeps its retrieval chunks
 * in step with indexing, keeps a person's conversations (erased and exported with them) and the
 * provider keys a secret rotation re-seals, and runs its jobs and `audit reembed`.
 */
import type { DocId } from "@audit/domain/ids"
import { Effect } from "effect"
import type { CalendarItems, CalendarReads, CalendarStore } from "../calendar/ports.ts"
import { defineFeature } from "../features.ts"
import type { GraphReads } from "../graph/ports.ts"
import { AI_DIGEST_CRON, aiDigestJob, runAiDigests } from "./digest.ts"
import { docUpkeepJob, reviewDoc, startDocUpkeepIndexer } from "./doc-upkeep.ts"
import { plainParts } from "./generative.ts"
import { followIndexed, startEmbeddingIndexer } from "./indexing.ts"
import type { AiModels } from "./models.ts"
import {
  AiConfigStore,
  AiConversationStore,
  type AiIndexStore,
  type AiProposalStore,
  type AiProviderGateway,
  type AiReads,
  type AiUpkeepStore,
  type AiUsageStore,
} from "./ports.ts"
import { aiProposalExpireJob, expireProposals } from "./proposals.ts"
import { reembedAll, reembedJob } from "./reembed.ts"
import { aiRetentionJob, purgeAiConversations } from "./retention.ts"
import { semanticEntityIds } from "./retrieval.ts"
import { embeddingSyncJob, syncEntity } from "./sync.ts"

/** The assistant's own services, from its adapters. */
export type AssistantServices =
  | AiConfigStore
  | AiUsageStore
  | AiConversationStore
  | AiProposalStore
  | AiIndexStore
  | AiUpkeepStore
  | AiReads
  | AiModels
  | AiProviderGateway

/** What its tools act on besides core: calendar's and the graph's services. */
export type AssistantRequirements =
  | AssistantServices
  | CalendarStore
  | CalendarReads
  | CalendarItems
  | GraphReads

/** Conversation retention runs daily at 05:00 UTC. */
const AI_RETENTION_CRON = "0 5 * * *"
/** Pending proposals are expired hourly; each has a 24 h window. */
const AI_PROPOSAL_EXPIRE_CRON = "0 * * * *"

export const assistantFeature = defineFeature<AssistantRequirements>({
  id: "assistant",
  contributes: {
    rankers: [{ rank: ({ text }) => Effect.map(semanticEntityIds(text, {}), (ids) => [ids]) }],
    indexFollowers: [{ indexed: followIndexed }],
    personalData: [
      {
        erase: (userId) =>
          Effect.flatMap(Effect.service(AiConversationStore), (store) => store.erasePerson(userId)),
        // Private to the person, so exported whole, each answer as plain Markdown: generated
        // blocks as their text version.
        export: (_viewer, userId) =>
          Effect.gen(function* () {
            const conversations = yield* (yield* AiConversationStore).exportConversations(userId)
            return {
              aiConversations: conversations.map((conversation) => ({
                ...conversation,
                messages: conversation.messages.map((message) => ({
                  ...message,
                  parts: plainParts(message.parts),
                })),
              })),
            }
          }),
      },
    ],
    sealedValues: [
      {
        key: "aiKeys",
        label: "AI provider key",
        purpose: "ai-key",
        list: Effect.flatMap(Effect.service(AiConfigStore), (store) => store.listSealedKeys),
        update: (id, sealed) =>
          Effect.flatMap(Effect.service(AiConfigStore), (store) =>
            store.updateSealedKey(id, sealed),
          ),
      },
    ],
    jobs: [
      {
        definition: embeddingSyncJob,
        run: (data: typeof embeddingSyncJob.schema.Type) => syncEntity(data.entityId),
      },
      { definition: reembedJob, run: () => reembedAll.execute({}) },
      {
        definition: aiRetentionJob,
        run: () => purgeAiConversations.execute({}),
        schedule: AI_RETENTION_CRON,
      },
      {
        definition: docUpkeepJob,
        run: (data: typeof docUpkeepJob.schema.Type) => reviewDoc(data.docId as DocId),
      },
      {
        definition: aiProposalExpireJob,
        run: () => expireProposals(),
        schedule: AI_PROPOSAL_EXPIRE_CRON,
      },
      { definition: aiDigestJob, run: () => runAiDigests, schedule: AI_DIGEST_CRON },
    ],
    backgroundWork: [{ start: startEmbeddingIndexer }, { start: startDocUpkeepIndexer }],
    commands: [
      {
        name: "reembed",
        usage: "reembed                      Drop embeddings and queue every item for re-embedding",
        run: (_args, print) =>
          Effect.gen(function* () {
            const result = yield* reembedAll.execute({})
            print(`Queued ${result.queued} embedding job(s); the running server processes them.`)
          }),
      },
    ],
  },
})
