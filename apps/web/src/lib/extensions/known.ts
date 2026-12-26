import type { EnabledComponent } from "@audit/domain/components/schema"
import { useSyncExternalStore } from "react"

const NONE: ReadonlyArray<EnabledComponent> = []

/**
 * The same list for code outside React (the editor's plugins), kept by `ComponentBridge`.
 * `undefined` until the list first arrives.
 */
let current: ReadonlyArray<EnabledComponent> | undefined
const listeners = new Set<() => void>()

export const setKnownComponents = (components: ReadonlyArray<EnabledComponent>): void => {
  if (current === components) return
  current = components
  for (const listener of listeners) listener()
}

export const knownComponents = (): ReadonlyArray<EnabledComponent> => current ?? NONE

export const onKnownComponentsChange = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const useKnownComponents = (): ReadonlyArray<EnabledComponent> =>
  useSyncExternalStore(onKnownComponentsChange, knownComponents, knownComponents)
