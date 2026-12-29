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
  return () => {
    set.delete(handler)
    if (set.size === 0) handlers.delete(key)
  }
}

/**
 * Hands a component push from the realtime connection to its handlers. A handler that throws is
 * the component's fault: it is reported, and the others still run.
 */
export const dispatchComponentRealtime = (event: ComponentRealtimeEvent): void => {
  for (const handler of handlers.get(keyOf(event.componentId, event.topic)) ?? []) {
    try {
      handler(event.data)
    } catch (error) {
      console.error(`Component ${event.componentId} failed on realtime topic ${event.topic}`, error)
    }
  }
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
