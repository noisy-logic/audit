/**
 * The one place web-core's framework-free stores become Solid signals. Every store has the same
 * shape (`get` and `subscribe`), so one adapter serves them all; the named signals below are the
 * ones the interface reads.
 */
import { announcement as announcementStore } from "@audit/web-core/announce"
import { isOnline, subscribeOnline } from "@audit/web-core/connection"
import { navigationEntries } from "@audit/web-core/navigation"
import { commandPaletteOpen } from "@audit/web-core/palette/store"
import { reducedMotion as reducedMotionStore } from "@audit/web-core/reduced-motion"
import { shortcutsHelpOpen } from "@audit/web-core/shortcuts/help-store"
import type { Readable } from "@audit/web-core/store"
import { systemDark as systemDarkStore } from "@audit/web-core/theme"
import { whenIdle } from "@audit/web-core/idle"
import { createSignal, onCleanup, type Accessor } from "solid-js"

/** `store` as a signal, following it until the calling owner (component, root) is disposed. */
export const fromStore = <T>(store: Readable<T>): Accessor<T> => {
  // Stores hand out new arrays and objects on change; compare by identity like they do.
  const [value, setValue] = createSignal<T>(store.get(), { equals: Object.is })
  onCleanup(store.subscribe(() => setValue(() => store.get())))
  return value
}

const onlineStore: Readable<boolean> = { get: isOnline, subscribe: subscribeOnline }

/** Whether the server can be reached: the browser is online and the server answered last time. */
export const useOnline = () => fromStore(onlineStore)
export const useNavigationEntries = () => fromStore(navigationEntries)
export const usePaletteOpen = () => fromStore(commandPaletteOpen)
export const useShortcutsHelpOpen = () => fromStore(shortcutsHelpOpen)
export const useAnnouncement = () => fromStore(announcementStore)
export const useSystemDark = () => fromStore(systemDarkStore)
export const useReducedMotion = () => fromStore(reducedMotionStore)

/**
 * False until the browser is idle after the caller mounted (`whenIdle`), or until the returned
 * `wake` is called first: what a page draws after its content (an editor, a picker) starts then,
 * or on its first use.
 */
export const createIdleStart = (): [started: Accessor<boolean>, wake: () => void] => {
  const [started, setStarted] = createSignal(false)
  const cancel = whenIdle(() => setStarted(true))
  onCleanup(cancel)
  return [
    started,
    () => {
      cancel()
      setStarted(true)
    },
  ]
}
