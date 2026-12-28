import { LINKS_CHANGED } from "@audit/component-sdk/web"
import type { DomainEvent } from "@audit/domain/events"
import type { QueryClient } from "@tanstack/query-core"
import type { RealtimeFeature } from "../realtime/cache.ts"
import { adminComponentsKey, componentsKey } from "./enabled.ts"

type ComponentRealtimeEvent = Extract<DomainEvent, { _tag: "ComponentRealtime" }>
type Handler = (data: unknown) => void

/** Handlers by `<component id> <topic>`. */
const handlers = new Map<string, Set<Handler>>()

const keyOf = (componentId: string, topic: string) => `${componentId} ${topic}`

/**
 * The components whose code has listened to a topic, and the last push of each topic to those that
 * have not yet: a component's code comes a while after the page (when the browser is idle), and
 * what its server said meanwhile (it can be used now, say) must reach it.
 */
const listening = new Set<string>()
const early = new Map<string, Map<string, unknown>>()

/** Calls `handler` for each `host.realtime.publish(…, topic, data)` of the component's server. */
export const onComponentRealtime = (
  componentId: string,
  topic: string,
  handler: Handler,
): (() => void) => {
  const key = keyOf(componentId, topic)
  const set = handlers.get(key) ?? new Set<Handler>()
  set.add(handler)
  handlers.set(key, set)
  const held = early.get(componentId)
  if (held !== undefined && held.has(topic)) {
    const data = held.get(topic)
    queueMicrotask(() => {
      if (set.has(handler)) run(componentId, topic, handler, data)
    })
  }
  if (!listening.has(componentId)) {
    listening.add(componentId)
    // For what it listens to as it starts; a panel opened later asks its server itself.
    setTimeout(() => early.delete(componentId))
  }
  return () => {
    set.delete(handler)
    if (set.size === 0) handlers.delete(key)
  }
}

/** Runs a handler; one that throws is the component's fault, reported, and the others still run. */
const run = (componentId: string, topic: string, handler: Handler, data: unknown) => {
  try {
    handler(data)
  } catch (error) {
    console.error(`Component ${componentId} failed on realtime topic ${topic}`, error)
  }
}

/** Hands a component push from the realtime connection to its handlers. */
export const dispatchComponentRealtime = (event: ComponentRealtimeEvent): void => {
  if (!listening.has(event.componentId)) {
    const held = early.get(event.componentId) ?? new Map<string, unknown>()
    held.set(event.topic, event.data)
    early.set(event.componentId, held)
  }
  for (const handler of handlers.get(keyOf(event.componentId, event.topic)) ?? [])
    run(event.componentId, event.topic, handler, event.data)
}

/**
 * Asks again for the link cards that show one of `keys`: the host says so on `links.changed` when
 * a provider's thing changed, or what this person may see of it did.
 */
const refreshLinkCards = (queryClient: QueryClient, data: unknown) => {
  const keys = (data as { readonly keys?: unknown } | null)?.keys
  if (!Array.isArray(keys) || keys.length === 0) return
  void queryClient.invalidateQueries({
    queryKey: ["links", "preview"],
    predicate: (query) =>
      ((query.state.data ?? []) as ReadonlyArray<{ readonly key?: string }>).some(
        (preview) => preview.key !== undefined && keys.includes(preview.key),
      ),
  })
}

/** The enabled components, and what their servers push to their own interfaces. */
export const componentsRealtime: RealtimeFeature = {
  events: {
    ComponentsChanged: { invalidate: () => [componentsKey, adminComponentsKey] },
    // Handed to the component's own web code (`onComponentRealtime`); the app's link cards follow
    // the host's own `links.changed`.
    ComponentRealtime: {
      apply: (queryClient, event) => {
        dispatchComponentRealtime(event)
        if (event.topic === LINKS_CHANGED) refreshLinkCards(queryClient, event.data)
      },
    },
  },
}
