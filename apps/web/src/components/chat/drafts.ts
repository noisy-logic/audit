import { draftsVersion, hasDraft } from "@audit/web-core/chat/drafts"
import { useStore } from "../../lib/use-store.ts"

/** Whether the channel has an unsent draft; re-renders when one is started or cleared. */
export const useHasDraft = (channelId: string): boolean => {
  useStore(draftsVersion)
  return hasDraft(channelId)
}
