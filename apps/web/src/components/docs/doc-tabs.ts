import { useSyncExternalStore } from "react"
import type { DocId } from "@audit/domain/ids"
import {
  docTabs,
  EMPTY_TABS,
  type DocTabsState,
  subscribeUnsavedSource,
  type UnsavedSource,
  unsavedSourceOf,
} from "@audit/web-core/docs/tabs"

/** The open tabs, in tab order. Re-renders on every change. */
export const useDocTabs = (): DocTabsState =>
  useSyncExternalStore(docTabs.subscribe, docTabs.get, () => EMPTY_TABS)

/** A doc's unsaved source-mode edits, re-rendering when they change. */
export const useUnsavedSource = (id: DocId): UnsavedSource | null =>
  useSyncExternalStore(
    subscribeUnsavedSource,
    () => unsavedSourceOf(id),
    () => null,
  )
