/**
 * Keeps embeddings close to content. Domain events that change indexed text, and other features'
 * items whose indexing changed (`followIndexed`), enqueue one sync per entity. The job is debounced: pg-boss delays it by a minute and drops duplicates within that
 * window, so a burst of edits becomes one sync that reads the latest content when it runs.
 */
import type { DomainEvent } from "@audit/domain/events"
import { Jobs } from "../shared/jobs.ts"
import { Effect, Stream } from "effect"
import { EventBus } from "../shared/event-bus.ts"
import { AiIndexStore } from "./ports.ts"
import type { IndexedRef, IndexReason } from "../contributions.ts"
import { scheduleUpkeepOfDocsLinkingTo } from "./doc-upkeep.ts"
import { isIndexable } from "./sources.ts"
import { embeddingSyncJob, writeChunks } from "./sync.ts"

/** Quiet period before a changed entity is re-indexed. */
export const DEBOUNCE_SECONDS = 60

/** Entities whose indexed text this event may change. */
const changedEntities = (event: DomainEvent): ReadonlyArray<string | null> => {
  switch (event._tag) {
    case "TaskChanged":
      return [event.entityId]
    case "DocChanged":
      return [event.docId]
    case "CommentChanged":
      return [event.taskId]
    case "MessageChanged":
      return [event.entityId]
    default:
      return []
  }
}

/**
 * The entity whose chunks cover a changed entity. A message reply is indexed inside its thread
 * root, so the root is what gets synced.
 */
const indexTarget = (entityId: string) =>
  Effect.gen(function* () {
    const store = yield* AiIndexStore
    return yield* store.findIndexTarget(entityId)
  })

/** Enqueues the debounced sync of one entity's chunks. */
export const scheduleSync = (entityId: string) =>
  Effect.gen(function* () {
    const jobs = yield* Jobs
    yield* jobs.enqueue(
      embeddingSyncJob,
      { entityId },
      {
        singletonKey: `embed:${entityId}`,
        singletonSeconds: DEBOUNCE_SECONDS,
        startAfter: DEBOUNCE_SECONDS,
      },
    )
  })

/** Enqueues the debounced sync for every entity the event touched. */
export const scheduleEmbeddingSync = (event: DomainEvent) =>
  Effect.gen(function* () {
    for (const entityId of changedEntities(event)) {
      if (entityId === null) continue
      yield* scheduleSync(event._tag === "MessageChanged" ? yield* indexTarget(entityId) : entityId)
    }
  })

/** Forks the subscriber that turns domain events into sync jobs. Lives as long as the scope. */
export const startEmbeddingIndexer = Effect.gen(function* () {
  const bus = yield* EventBus
  const events = yield* bus.subscribe
  yield* events.pipe(
    Stream.runForEach((event) =>
      scheduleEmbeddingSync(event).pipe(
        Effect.catchCause((cause) => Effect.logWarning("embedding index scheduling failed", cause)),
      ),
    ),
    Effect.forkScoped,
  )
})

/**
 * What the assistant does once items were indexed: their chunks follow. A changed item (another
 * feature's) is synced after the quiet period and the docs linking to it reviewed, as a changed
 * task is; a rebuilt one is rechunked at once where it had chunks, and a restored one always.
 */
export const followIndexed = (items: ReadonlyArray<IndexedRef>, reason: IndexReason) =>
  Effect.gen(function* () {
    for (const item of items) {
      if (!isIndexable(item.type)) continue
      if (reason === "changed") {
        yield* scheduleSync(item.id)
        yield* scheduleUpkeepOfDocsLinkingTo(item.id)
        continue
      }
      if (reason === "reindex" && !(yield* (yield* AiIndexStore).hasChunks(item.id))) continue
      if ((yield* writeChunks(item.id)).length === 0) continue
      yield* (yield* Jobs).enqueue(
        embeddingSyncJob,
        { entityId: item.id },
        { singletonKey: `embed:${item.id}` },
      )
    }
  })
