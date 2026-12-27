import { useSyncExternalStore } from "react"
import type { Readable } from "@audit/web-core/store"

/** A web-core store's value; re-renders when it changes. */
export const useStore = <T>(store: Readable<T>): T =>
  useSyncExternalStore(store.subscribe, store.get, store.get)
