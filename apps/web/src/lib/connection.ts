import { useSyncExternalStore } from "react"

/**
 * Whether the app can talk to the server: the browser says it is online (`navigator.onLine` and
 * its `online`/`offline` events) and the server answered the last time anything asked — an API
 * call or the realtime connection. Either one failing on the network makes the app offline;
 * the next answer brings it back.
 */
let serverReachable = true
const listeners = new Set<() => void>()

const emit = () => {
  for (const listener of listeners) listener()
}

const onBrowserChange = () => {
  // Back on the network: let the next request or reconnect decide about the server.
  if (navigator.onLine) serverReachable = true
  emit()
}

/** Runs `listener` whenever the app goes online or offline; returns the unsubscribe. */
export const subscribeOnline = (listener: () => void): (() => void) => {
  if (listeners.size === 0) {
    window.addEventListener("online", onBrowserChange)
    window.addEventListener("offline", onBrowserChange)
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      window.removeEventListener("online", onBrowserChange)
      window.removeEventListener("offline", onBrowserChange)
    }
  }
}

/** `true` while the app can reach the server. */
export const isOnline = (): boolean => navigator.onLine && serverReachable

/**
 * Records whether the server just answered (`true`) or a request never reached it (`false`).
 * Called by `callApi` and the realtime connection; a server that answers with an error status is
 * reachable.
 */
export const reportServerReachable = (reachable: boolean): void => {
  if (reachable === serverReachable) return
  serverReachable = reachable
  emit()
}

/** `true` while the app can reach the server; re-renders when that changes. */
export const useOnline = (): boolean => useSyncExternalStore(subscribeOnline, isOnline, () => true)

/**
 * Asks the server whether it is there, after a realtime connection dropped: a socket can end for
 * reasons that are not the network, so only an unanswered request marks the app offline.
 */
export const checkServer = async (): Promise<void> => {
  try {
    await fetch("/api/setup", { cache: "no-store" })
    reportServerReachable(true)
  } catch {
    reportServerReachable(false)
  }
}
