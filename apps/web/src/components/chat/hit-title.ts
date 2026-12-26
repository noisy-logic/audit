import { useLingui } from "@lingui/react/macro"
import { useQuery } from "@tanstack/react-query"
import type { SearchHit } from "@audit/domain/search/schema"
import { channelsQuery } from "@audit/web-core/chat/queries"
import { channelTitle } from "@audit/web-core/chat/channel-title"

/**
 * The name to show for a search hit or recent item. A direct message has no name of its own, so
 * it takes the names of the people in it.
 */
export function useHitTitle(): (hit: Pick<SearchHit, "type" | "entityId" | "title">) => string {
  const { t } = useLingui()
  const channels = useQuery(channelsQuery)
  return (hit) => {
    if (hit.title !== "") return hit.title
    if (hit.type !== "channel") return t`Untitled`
    const channel = channels.data?.find((candidate) => candidate.id === hit.entityId)
    return (channel === undefined ? "" : channelTitle(channel)) || t`Direct message`
  }
}
