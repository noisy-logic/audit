import { useEffect } from "react"
import type { EntityId } from "@audit/domain/ids"
import { recordRecentLater } from "@audit/web-core/search"

/** Records an item as recently opened after the view has stayed mounted for a short debounce. */
export const useRecordRecent = (entityId: EntityId | null | undefined) => {
  useEffect(() => {
    if (entityId === null || entityId === undefined) return
    return recordRecentLater(entityId)
  }, [entityId])
}
