import type { EntityRef } from "@audit/domain/docs/schema"
import type { EntityId } from "@audit/domain/ids"
import type { PresenceViewer } from "@audit/domain/realtime"
import { useEffect, useMemo, useSyncExternalStore } from "react"
import { joinPresence, presenceOf, setPresenceFocus } from "@audit/web-core/realtime/connection"
import { linkedEntityScope, subscribeScopes } from "@audit/web-core/realtime/scopes"

/** Subscribes the realtime connection to `scopes` while the calling component is mounted. */
export const useRealtimeScopes = (scopes: ReadonlyArray<string | null>) => {
  const key = scopes.filter((scope): scope is string => scope !== null).join("|")
  useEffect(() => (key === "" ? undefined : subscribeScopes(key.split("|"))), [key])
}

/** Follows a live entity a note shows while mounted (`linkedEntityScope`). */
export const useLinkedEntityScope = (ref: EntityRef | null | undefined, inNote: boolean) =>
  useRealtimeScopes([linkedEntityScope(ref, inNote)])

const NO_VIEWERS: ReadonlyArray<PresenceViewer> = []

/**
 * Live viewers of `scope` (including the current user; callers filter). `focusEntityId` is what the
 * caller has open inside that scope; changes are sent to the server throttled by the server itself.
 */
export const usePresence = (
  scope: string | null,
  focusEntityId: EntityId | null = null,
): ReadonlyArray<PresenceViewer> => {
  useEffect(() => (scope === null ? undefined : joinPresence(scope)), [scope])
  useEffect(() => {
    if (scope !== null) setPresenceFocus(scope, focusEntityId)
  }, [scope, focusEntityId])
  const viewers = useMemo(() => presenceOf(scope), [scope])
  return useSyncExternalStore(viewers.subscribe, viewers.get, () => NO_VIEWERS)
}
