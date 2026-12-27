import type { DomainEvent } from "@audit/domain/events"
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

/** The enabled components, and what their servers push to their own interfaces. */
export const componentsRealtime: RealtimeFeature = {
  events: {
    ComponentsChanged: { invalidate: () => [componentsKey, adminComponentsKey] },
    // Handed to the component's own web code (`onComponentRealtime`); no app query depends on it.
    ComponentRealtime: { apply: (_queryClient, event) => dispatchComponentRealtime(event) },
  },
}
