/**
 * Follows the list of enabled components for the signed-in frame. The component runtime (its own
 * chunk) loads only once the list holds a component, so a workspace without any downloads nothing
 * of it; a page of a component opened directly loads it too, and reads the same list.
 */
import type { EnabledComponent } from "@audit/domain/components/schema"
import { provideComponentBlockHost } from "@audit/web-core/editor/component-host"
import { enabledComponentsQuery } from "@audit/web-core/extensions/enabled"
import { createStore, type Readable } from "@audit/web-core/store"
import { QueryObserver } from "@tanstack/query-core"
import { type AppDeps, setAppDeps } from "./app-deps.ts"

const list = createStore<ReadonlyArray<EnabledComponent> | undefined>(undefined)

/** The enabled components; `undefined` until the list first arrives. */
export const enabledComponents: Readable<ReadonlyArray<EnabledComponent> | undefined> = list

/** Starts following the list; the returned function stops. */
export const watchComponents = (deps: AppDeps): (() => void) => {
  setAppDeps(deps)
  const observer = new QueryObserver(deps.queryClient, enabledComponentsQuery)
  let started = false
  const stop = observer.subscribe((result) => {
    if (result.data === undefined) return
    list.set(result.data)
    if (started || result.data.length === 0) return
    started = true
    // The runtime, and the editor's host of component blocks it draws through.
    void import("./places.tsx").then((places) =>
      provideComponentBlockHost(places.createComponentBlockHost()),
    )
  })
  return () => {
    stop()
    list.set(undefined)
  }
}
