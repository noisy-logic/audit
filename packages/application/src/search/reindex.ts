import type { EntityType } from "@audit/domain/entity"
import type { DocId, EntityId, ProjectId } from "@audit/domain/ids"
import { ReindexResult, ReindexStatus } from "@audit/domain/search/schema"
import { isJsonNode } from "@audit/editor/json"
import { jsonToSharedText } from "@audit/editor/text"
import { EMPTY_DOC } from "@audit/editor/ydoc"
import { Cause, Data, Effect, Exit, Schema } from "effect"
import { Authz } from "../authz.ts"
import * as Command from "../command.ts"
import { followIndexing, type IndexReason } from "../contributions.ts"
import { syncDocLinks, syncDocReferences } from "../docs/links.ts"
import { type IndexedItem, ItemResolvers } from "../items.ts"
import { syncContentReferences } from "../references.ts"
import { defineJob, Jobs } from "../shared/jobs.ts"
import { Transactions } from "../shared/transactions.ts"
import { EventBus } from "../shared/event-bus.ts"
import { DurableOutbox } from "../components/hooks.ts"
import { CommandScope, record } from "../trail.ts"
import {
  DERIVED_UPGRADE,
  INDEX_SOURCE_KINDS,
  type IndexSource,
  SearchReads,
  SearchStore,
} from "./ports.ts"
import { channelSearchText, projectSearchText, taskSearchText } from "./text.ts"

const Reindexed = Schema.Struct({ updated: Schema.Number, failed: Schema.Number })

/** Rows the rebuild could not derive for a reason a later try may not have (`Cause.hasDies`). */
export class ReindexIncomplete extends Data.TaggedError("ReindexIncomplete")<{
  readonly failed: number
}> {}

/** Entities rewritten per transaction; each batch holds its row locks only until it commits. */
export const REINDEX_BATCH_SIZE = 500

const requireSettings = Effect.gen(function* () {
  const authz = yield* Authz
  yield* authz.requireCapability("workspace.settings")
})

const searchText = (source: IndexSource): string => {
  switch (source.kind) {
    case "task":
      return taskSearchText(`${source.key}-${source.number}`, source.description)
    case "project":
      return projectSearchText(source.key, source.name)
    case "channel":
      return channelSearchText(source.name, source.topic)
    case "message":
    case "comment":
      return source.bodyText
    case "doc":
      return jsonToSharedText(isJsonNode(source.content) ? source.content : null)
    case "item":
      return source.text
  }
}

/**
 * Everything an entity's text yields, rebuilt from the text itself: its search text; a doc's plain
 * text, anchors, tags (live docs only) and references; the mention, wikilink and embed references
 * of a message, comment, task or an item's rich text; then whatever follows indexing (the
 * assistant's chunks) is told why it was indexed. Rebuilds what older versions derived differently
 * (titles in snippets and chunks, chat links not recorded).
 */
export const rederiveSource = (source: IndexSource, reason: IndexReason = "reindex") =>
  Effect.gen(function* () {
    const store = yield* SearchStore
    const id = source.id as EntityId
    const text = searchText(source)
    if (source.kind === "item") yield* store.updateTitleAndText(source.id, source.title, text)
    else yield* store.updateSearchText(source.id, text)
    switch (source.kind) {
      case "doc": {
        const json = isJsonNode(source.content) ? source.content : EMPTY_DOC
        yield* store.updateDocText(source.id, text)
        yield* (source.deleted ? syncDocReferences : syncDocLinks)(source.id as DocId, json)
        break
      }
      case "message":
      case "comment":
        yield* syncContentReferences(id, source.body)
        break
      case "task":
        yield* syncContentReferences(id, source.description)
        break
      case "item":
        if (source.content !== null) yield* syncContentReferences(id, source.content)
        break
    }
    yield* followIndexing(
      [{ id, type: source.kind === "item" ? source.type : source.kind }],
      reason,
    )
  })

/**
 * `effect` in a transaction of its own, outside any command: what it announces (`ItemsIndexed`)
 * reaches durable subscribers with the transaction and everyone else once it committed.
 */
export const indexingTransaction = <A, E, R>(name: string, effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const scope = CommandScope.of({ name, events: [], trailEntries: 0 })
    const outbox = yield* DurableOutbox
    const result = yield* (yield* Transactions).withTransaction(
      Effect.suspend(() => {
        // A transaction that collided is run again: start each attempt with no events.
        scope.events.length = 0
        return effect.pipe(Effect.tap(() => outbox.write(scope.events)))
      }).pipe(Effect.provideService(CommandScope, scope)),
    )
    yield* (yield* EventBus).publish(scope.events)
    return result
  })

/** `rederiveSource` for each source in one transaction, outside any command. */
const rederiveAll = (sources: ReadonlyArray<IndexSource>) =>
  indexingTransaction(
    "search.reindex",
    Effect.forEach(sources, (source) => rederiveSource(source), { discard: true }),
  )

/**
 * What the reindex walks: core's kinds, then each type whose resolver indexes its items on this
 * instance (a feature's or a running component's).
 */
export const sourceKinds = Effect.gen(function* () {
  const resolvers = yield* ItemResolvers
  const indexedTypes = resolvers.indexing().flatMap((resolver) => resolver.types)
  return [...INDEX_SOURCE_KINDS, ...indexedTypes]
})

/**
 * One page of sources of `kind` after `afterId`, and the id to continue after (`null` once the
 * page was the last). A resolver-indexed type's page is its ids, with the title, text and rich
 * text its resolver gives them; ids it skips keep what they had.
 */
export const pageSources = (
  kind: (typeof INDEX_SOURCE_KINDS)[number] | EntityType,
  afterId: string | null,
  limit: number,
  projectId?: ProjectId,
) =>
  Effect.gen(function* () {
    const store = yield* SearchStore
    const core = INDEX_SOURCE_KINDS.find((known) => known === kind)
    if (core !== undefined) {
      const sources = yield* store.listIndexSources(core, afterId, limit, projectId)
      return { sources, next: sources.length < limit ? null : sources.at(-1)!.id }
    }
    const ids = yield* store.listEntityIds(kind, afterId, limit, projectId)
    const index = (yield* ItemResolvers).forType(kind)?.index
    const items = ids.length === 0 || index === undefined ? [] : yield* index(ids)
    const sources = items.map((item) => itemSource(kind, item))
    return { sources, next: ids.length < limit ? null : ids.at(-1)! }
  })

const itemSource = (type: EntityType, item: IndexedItem): IndexSource => ({
  kind: "item",
  id: item.id,
  type,
  title: item.title,
  text: item.text,
  content: item.content ?? null,
})

/**
 * Items indexed again from what their type's resolver gives now: the call a feature or a
 * component makes after it changes them, inside its own transaction.
 */
export const indexItems = (type: EntityType, ids: ReadonlyArray<EntityId>) =>
  Effect.gen(function* () {
    const index = (yield* ItemResolvers).forType(type)?.index
    if (index === undefined || ids.length === 0) return
    for (const item of yield* index(ids)) yield* rederiveSource(itemSource(type, item), "changed")
  })

/** Every entity `projectId` holds, derived again: a restored project comes back up to date. */
export const rederiveProject = (projectId: ProjectId) =>
  Effect.gen(function* () {
    for (const kind of yield* sourceKinds) {
      let afterId: string | null = null
      while (true) {
        const page: { readonly sources: ReadonlyArray<IndexSource>; readonly next: string | null } =
          yield* pageSources(kind, afterId, REINDEX_BATCH_SIZE, projectId)
        for (const source of page.sources) yield* rederiveSource(source, "restored")
        if (page.next === null) break
        afterId = page.next
      }
    }
  })

/** Records a finished reindex; its own short transaction, after every batch committed. */
const recordReindex = Command.make("search.reindex", {
  input: Reindexed,
  output: Reindexed,
  authorize: () => requireSettings,
  run: (input) =>
    Effect.gen(function* () {
      yield* record({
        action: "search.reindexed",
        details: { updated: input.updated, failed: input.failed },
      })
      return input
    }),
})

/**
 * Recomputes every indexed entity, deleted ones included (`rederiveSource`), `batchSize` entities
 * per transaction in id order. Writing the column fires the search trigger, so the tsvector also
 * follows the current text-search config. Backlink panels are not told: nothing they show changes
 * meaning.
 *
 * One bad row does not stop the rest: a batch that fails is run again a row per transaction, and
 * each row that still fails is logged and left as it was. The rebuild is recorded as done
 * (`DERIVED_UPGRADE`) unless a later try could still help: a row failed unexpectedly (a defect,
 * such as a lost connection) and this is not the job's last try (`lastTry`), in which case it
 * fails with `ReindexIncomplete` and the queue runs it again. A row refused by the domain (bad
 * stored data) fails the same way every time, so it never holds the rebuild back.
 */
export const reindexSearchInBatches = (
  batchSize: number,
  { lastTry = true }: { readonly lastTry?: boolean } = {},
) =>
  Effect.gen(function* () {
    yield* requireSettings
    const store = yield* SearchStore
    let updated = 0
    let failed = 0
    let retryable = 0
    for (const kind of yield* sourceKinds) {
      let afterId: string | null = null
      while (true) {
        const page: { readonly sources: ReadonlyArray<IndexSource>; readonly next: string | null } =
          yield* pageSources(kind, afterId, batchSize)
        const sources = page.sources
        const batch = yield* Effect.exit(rederiveAll(sources))
        if (Exit.isSuccess(batch)) updated += sources.length
        else {
          if (Cause.hasInterruptsOnly(batch.cause)) return yield* Effect.failCause(batch.cause)
          for (const source of sources) {
            const one = yield* Effect.exit(rederiveAll([source]))
            if (Exit.isSuccess(one)) {
              updated += 1
              continue
            }
            if (Cause.hasInterruptsOnly(one.cause)) return yield* Effect.failCause(one.cause)
            failed += 1
            if (Cause.hasDies(one.cause)) retryable += 1
            yield* Effect.logWarning("search reindex left a row as it was", one.cause).pipe(
              Effect.annotateLogs({ kind, entityId: source.id }),
            )
          }
        }
        if (page.next === null) break
        afterId = page.next
      }
    }
    if (retryable > 0 && !lastTry) return yield* new ReindexIncomplete({ failed: retryable })
    yield* store.markDerivedUpgrade(DERIVED_UPGRADE)
    return yield* recordReindex.execute({ updated, failed })
  })

export const reindexSearch = reindexSearchInBatches(REINDEX_BATCH_SIZE)

/**
 * The reindex runs in the background; the request command only queues it. Tries spaced out, so
 * a row that failed for a passing reason (`ReindexIncomplete`) gets another chance.
 */
export const reindexJob = defineJob("search.reindex", Schema.Struct({}), {
  retryLimit: 3,
  retryDelaySeconds: 60,
  retryDelayMaxSeconds: 900,
})

/**
 * Queues one reindex when the current version's rebuild (`DERIVED_UPGRADE`) has not run: the
 * server calls it at start, so an upgrade rebuilds the data older versions derived.
 */
export const queueDerivedUpgrade = Effect.gen(function* () {
  const store = yield* SearchStore
  if (yield* store.hasDerivedUpgrade(DERIVED_UPGRADE)) return
  const jobs = yield* Jobs
  yield* jobs.enqueue(reindexJob, {}, { singletonKey: "search.reindex" })
})

/** Queues one reindex; a second request while one is waiting is absorbed by the singleton key. */
export const requestReindex = Command.make("search.reindex.request", {
  input: Schema.Struct({}),
  output: ReindexResult,
  authorize: () =>
    Effect.gen(function* () {
      const authz = yield* Authz
      yield* authz.requireCapability("workspace.settings")
    }),
  run: () =>
    Effect.gen(function* () {
      const jobs = yield* Jobs
      yield* record({ action: "search.reindex_requested" })
      yield* jobs.enqueue(reindexJob, {}, { singletonKey: "search.reindex" })
      return { queued: true as const }
    }),
})

/**
 * The latest request and completion, read from the trail. Queued until a completion recorded after
 * the latest request exists.
 */
export const reindexStatus = Effect.gen(function* () {
  const authz = yield* Authz
  yield* authz.requireCapability("workspace.settings")
  const reads = yield* SearchReads
  const requested = yield* reads.findLatestTrailMark("search.reindex_requested")
  const done = yield* reads.findLatestTrailMark("search.reindexed")
  if (requested === undefined) {
    const idle: ReindexStatus = {
      state: "idle",
      requestedAt: null,
      completedAt: null,
      updated: null,
    }
    return idle
  }
  if (done !== undefined && done.seq > requested.seq) {
    const finished: ReindexStatus = {
      state: "done",
      requestedAt: requested.at,
      completedAt: done.at,
      updated: done.updated,
    }
    return finished
  }
  const queued: ReindexStatus = {
    state: "queued",
    requestedAt: requested.at,
    completedAt: null,
    updated: null,
  }
  return queued
})
