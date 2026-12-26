/**
 * The one shape state outside a framework takes: a value read with `get` and watched with
 * `subscribe`. Each interface turns it into its own reactive value with a small adapter (React's
 * `useSyncExternalStore`, a Solid signal), so the logic here never imports a framework.
 */
export interface Readable<T> {
  readonly get: () => T
  /** Runs `listener` after every change; returns the unsubscribe. */
  readonly subscribe: (listener: () => void) => () => void
}

export interface Store<T> extends Readable<T> {
  /** Replaces the value; listeners run only when it changed (`Object.is`). */
  readonly set: (next: T) => void
}

/** A store holding `initial`. */
export const createStore = <T>(initial: T): Store<T> => {
  let current = initial
  const listeners = new Set<() => void>()
  return {
    get: () => current,
    set: (next) => {
      if (Object.is(next, current)) return
      current = next
      for (const listener of listeners) listener()
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}
