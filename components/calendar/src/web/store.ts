/**
 * State outside a framework: a value read with `get` and watched with `subscribe`, the shape the
 * app's interfaces turn into their own reactive values.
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
