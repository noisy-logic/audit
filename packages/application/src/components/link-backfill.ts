/**
 * Addresses written before a link provider ran: when a component with links is installed or
 * enabled, a background job reads every message, comment, task, event and doc once and records
 * the outside things they name (`syncExternalLinks`), a page per transaction. Saves keep them in
 * step from then on.
 */
import { CurrentActor } from "@audit/domain/actor"
import type { EntityId } from "@audit/domain/ids"
import { addressesIn } from "@audit/domain/components/links"
import { Effect, Schema } from "effect"
import { syncExternalLinks } from "../references.ts"
import { type IndexSource, SearchStore } from "../search/ports.ts"
import { defineJob, Jobs } from "../shared/jobs.ts"
import { Transactions } from "../shared/transactions.ts"
import { CommandScope } from "../trail.ts"
import { LinkDirectory } from "./links.ts"

export const linkBackfillJob = defineJob(
  "links.backfill",
  Schema.Struct({ componentId: Schema.String }),
  { retryLimit: 3, retryDelaySeconds: 60, retryDelayMaxSeconds: 900 },
)

const PAGE = 500

/** The kinds whose rich text may hold addresses, and where each keeps it. */
const RICH_TEXT = {
  message: (source: IndexSource) => (source.kind === "message" ? source.body : null),
  comment: (source: IndexSource) => (source.kind === "comment" ? source.body : null),
  task: (source: IndexSource) => (source.kind === "task" ? source.description : null),
  event: (source: IndexSource) => (source.kind === "event" ? source.description : null),
  doc: (source: IndexSource) => (source.kind === "doc" ? source.content : null),
} as const

/** Queues the walk for a component that declares links; one waits at a time per component. */
export const queueLinkBackfill = (componentId: string) =>
  Effect.gen(function* () {
    const jobs = yield* Jobs
    yield* jobs.enqueue(
      linkBackfillJob,
      { componentId },
      { singletonKey: `links.backfill:${componentId}` },
    )
  })

/**
 * Records the outside things every source names, a page per transaction. Does nothing on an
 * instance where the component's providers are not running: its keys would not be recognised.
 */
export const backfillExternalLinks = (componentId: string) =>
  Effect.gen(function* () {
    const directory = yield* LinkDirectory
    if (!directory.running(componentId)) return
    const store = yield* SearchStore
    const transactions = yield* Transactions
    for (const [kind, richText] of Object.entries(RICH_TEXT)) {
      let afterId: string | null = null
      while (true) {
        const sources: ReadonlyArray<IndexSource> = yield* store.listIndexSources(
          kind as keyof typeof RICH_TEXT,
          afterId,
          PAGE,
        )
        const withAddresses = sources.flatMap((source) => {
          const json = richText(source)
          return addressesIn(json).length === 0 ? [] : [{ id: source.id as EntityId, json }]
        })
        if (withAddresses.length > 0) {
          yield* transactions.withTransaction(
            Effect.forEach(withAddresses, ({ id, json }) => syncExternalLinks(id, json), {
              discard: true,
            }).pipe(
              Effect.provideService(
                CommandScope,
                CommandScope.of({ name: "links.backfill", events: [], trailEntries: 0 }),
              ),
              Effect.provideService(CurrentActor, {
                _tag: "system",
                reason: `component:${componentId}`,
              }),
            ),
          )
        }
        if (sources.length < PAGE) break
        afterId = sources.at(-1)!.id
      }
    }
  })
