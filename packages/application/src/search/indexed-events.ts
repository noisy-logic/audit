/**
 * `ItemsIndexed`: what components holding `content.read_all` hear once an item's text was derived
 * again. Core's own edits announce it from the events they emit (`indexedByEdits`); rebuilds,
 * restores and features' or components' items from `followIndexing` (`gatherIndexed`).
 */
import { type DomainEvent, ItemsIndexed } from "@audit/domain/events"
import type { EntityId } from "@audit/domain/ids"
import type { IndexedRef, IndexReason } from "../contributions.ts"

/** Items per event: a rebuild of thousands of items becomes events of this size. */
const ITEMS_PER_EVENT = 500

type Indexed = { readonly ref: IndexedRef; readonly reason: IndexReason }

const ref = (id: EntityId, type: string, reason: IndexReason = "changed"): Indexed => ({
  ref: { id, type: type as IndexedRef["type"] },
  reason,
})

/** The item whose indexed text a core event changed, when it did. */
const indexedBy = (event: DomainEvent): Indexed | undefined => {
  switch (event._tag) {
    case "TaskChanged":
      if (event.entityId === null || event.kind === "moved") return undefined
      return ref(event.entityId, "task", event.kind === "restored" ? "restored" : "changed")
    case "CommentChanged":
      return event.entityId === null ? undefined : ref(event.entityId, "comment")
    case "DocChanged":
      switch (event.kind) {
        case "created":
        case "renamed":
        case "deleted":
        case "edited":
        case "repaired":
        case "version_restored":
          return ref(event.docId, "doc")
        case "restored":
          return ref(event.docId, "doc", "restored")
        default:
          return undefined
      }
    case "MessageChanged":
      switch (event.kind) {
        case "created":
        case "edited":
        case "deleted":
        case "purged":
          return ref(event.messageId, "message")
        // The root's thread text gained a reply.
        case "thread_reply":
          return event.entityId === null ? undefined : ref(event.entityId, "message")
        default:
          return undefined
      }
    default:
      return undefined
  }
}

/** Adds `items` to the scope's `ItemsIndexed` event for `reason`, starting one when it is full. */
export const gatherIndexed = (
  events: Array<DomainEvent>,
  items: ReadonlyArray<IndexedRef>,
  reason: IndexReason | "purged",
): void => {
  for (const item of items) {
    const at = events.findLastIndex(
      (event) =>
        event._tag === "ItemsIndexed" &&
        event.reason === reason &&
        event.items.length < ITEMS_PER_EVENT,
    )
    const current = at === -1 ? undefined : (events[at] as typeof ItemsIndexed.Type)
    if (current?.items.some((known) => known.id === item.id) === true) continue
    const next = ItemsIndexed.make({
      entityId: null,
      projectId: null,
      actorId: null,
      version: null,
      reason,
      items: [...(current?.items ?? []), { id: item.id, type: item.type }],
    })
    if (at === -1) events.push(next)
    else events[at] = next
  }
}

/** Adds to `events` the `ItemsIndexed` that core's edits among them stand for. */
export const indexedByEdits = (events: Array<DomainEvent>): void => {
  const edits = events.flatMap((event) => {
    const indexed = indexedBy(event)
    return indexed === undefined ? [] : [indexed]
  })
  for (const reason of ["changed", "restored"] as const) {
    const items = edits.filter((edit) => edit.reason === reason).map((edit) => edit.ref)
    if (items.length > 0) gatherIndexed(events, items, reason)
  }
}
