import { announcement, type Announcement } from "@audit/web-core/announce"
import { useStore } from "./use-store.ts"

/** The latest announcement, for the live region. */
export const useAnnouncement = (): Announcement => useStore(announcement)
