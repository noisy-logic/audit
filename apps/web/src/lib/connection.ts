import { useSyncExternalStore } from "react"
import { isOnline, subscribeOnline } from "@audit/web-core/connection"

/** `true` while the app can reach the server; re-renders when that changes. */
export const useOnline = (): boolean => useSyncExternalStore(subscribeOnline, isOnline, () => true)
