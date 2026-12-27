/**
 * Addresses written before a link provider ran: when a component with links is installed or
 * enabled, a background job reads every message, comment, task, doc and indexed item once and records
 * the outside things they name (`syncExternalLinks`), a page per transaction. Saves keep them in
 * step from then on.
 */
import { CurrentActor } from "@audit/domain/actor"
import type { EntityId } from "@audit/domain/ids"
import { addressesIn } from "@audit/domain/components/links"
import { Effect, Schema } from "effect"
import { syncExternalLinks } from "../references.ts"
import type { IndexSource } from "../search/ports.ts"
import { pageSources, sourceKinds } from "../search/reindex.ts"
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

/** Where a source keeps rich text that may hold addresses; `null` for kinds without. */
const richText = (source: IndexSource): unknown => {
  switch (source.kind) {
    case "message":
    case "comment":
      return source.body
    case "task":
      return source.description
    case "doc":
    case "item":
      return source.content
    case "project":
    case "channel":
      return null
  }
}

/** Kinds without rich text, skipped by the walk. */
const PLAIN: Readonly<Record<string, true>> = { project: true, channel: true }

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
    const transactions = yield* Transactions
    for (const kind of yield* sourceKinds) {
      if (PLAIN[kind] === true) continue
      let afterId: string | null = null
      while (true) {
        const page: { readonly sources: ReadonlyArray<IndexSource>; readonly next: string | null } =
          yield* pageSources(kind, afterId, PAGE)
        const sources = page.sources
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
        if (page.next === null) break
        afterId = page.next
      }
    }
  })
