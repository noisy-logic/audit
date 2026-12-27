/**
 * What realtime messages do to the query cache. Core holds no list of events: each part of the
 * app (the workspace core, tasks, docs, chat, the inbox, components) registers the events it
 * cares about with `registerRealtimeFeature`, a feature with `registerWebFeature` (`realtime`), and
 * an installed component's interface can register its own the same way.
 */
import type { DomainEvent } from "@audit/domain/events"
import type { RealtimeMessage } from "@audit/domain/realtime"
import type { QueryClient, QueryKey } from "@tanstack/query-core"
import { subscriptions } from "./scopes.ts"

export type EventTag = DomainEvent["_tag"]
export type EventOf<T extends EventTag> = Extract<DomainEvent, { readonly _tag: T }>

export interface EventHandler<E> {
  /** Query keys made stale by the event; prefixes cover every related query. */
  readonly invalidate?: (event: E) => ReadonlyArray<QueryKey>
  /** Updates the cache in place (or hands the event on), before the invalidations run. */
  readonly apply?: (queryClient: QueryClient, event: E) => void
}

export interface RealtimeFeature {
  readonly events?: { readonly [T in EventTag]?: EventHandler<EventOf<T>> }
  /**
   * Query families the feature's events keep current. A fresh subscription (no resume) does not
   * replay events committed before it, so these are refetched when it starts.
   */
  readonly liveKeys?: ReadonlyArray<QueryKey>
  /** Scopes to subscribe to for as long as the feature is registered (the person's inbox). */
  readonly scopes?: ReadonlyArray<string>
}

/** Each registered feature and how many registrations hold it: one counts however many. */
const features = new Map<RealtimeFeature, number>()

/**
 * Adds a feature's cache handling until the returned function is called. Registering the same
 * feature again does not apply its events twice.
 */
export const registerRealtimeFeature = (feature: RealtimeFeature): (() => void) => {
  features.set(feature, (features.get(feature) ?? 0) + 1)
  const release = (feature.scopes ?? []).map((scope) => subscriptions.add(scope))
  let done = false
  return () => {
    if (done) return
    done = true
    const left = (features.get(feature) ?? 1) - 1
    if (left <= 0) features.delete(feature)
    else features.set(feature, left)
    for (const stop of release) stop()
  }
}

const handlersOf = <T extends EventTag>(tag: T): ReadonlyArray<EventHandler<EventOf<T>>> =>
  [...features.keys()].flatMap((feature) => {
    const handler = feature.events?.[tag]
    return handler === undefined ? [] : [handler as EventHandler<EventOf<T>>]
  })

/** Query keys made stale by a domain event, from every registered feature. */
export const invalidationsFor = (event: DomainEvent): ReadonlyArray<QueryKey> =>
  handlersOf(event._tag).flatMap((handler) => handler.invalidate?.(event) ?? [])

/** Applies one realtime message to the query cache: features patch first, then invalidate. */
export const applyMessage = (queryClient: QueryClient, message: RealtimeMessage): void => {
  if (message._tag === "Resync") {
    void queryClient.invalidateQueries()
    return
  }
  const event = message.event
  for (const handler of handlersOf(event._tag)) handler.apply?.(queryClient, event)
  for (const key of invalidationsFor(event)) {
    void queryClient.invalidateQueries({ queryKey: key })
  }
}

/** Refetches every live query family, after a connection that could not resume. */
export const invalidateLiveKeys = (queryClient: QueryClient): void => {
  for (const feature of features.keys()) {
    for (const key of feature.liveKeys ?? []) void queryClient.invalidateQueries({ queryKey: key })
  }
}
