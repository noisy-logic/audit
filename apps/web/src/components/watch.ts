/**
 * Follows the list of enabled components for the signed-in frame. The component runtime (its own
 * chunk) loads only once the list holds a component, so a workspace without any downloads nothing
 * of it; a page of a component opened directly loads it too, and reads the same list. Otherwise it
 * waits for the browser to be idle: the components' entries, badges and commands come after the
 * page's content.
 */
import type { EnabledComponent } from "@audit/domain/components/schema"
import { provideComponentBlockHost } from "@audit/web-core/editor/component-host"
import { enabledComponentsQuery } from "@audit/web-core/extensions/enabled"
import { whenIdle } from "@audit/web-core/idle"
import { createStore, type Readable } from "@audit/web-core/store"
import { QueryObserver } from "@tanstack/query-core"
import { loadPart } from "../lib/lazy.ts"
import { type AppDeps, setAppDeps } from "./app-deps.ts"

const list = createStore<ReadonlyArray<EnabledComponent> | undefined>(undefined)

/** The enabled components; `undefined` until the list first arrives. */
export const enabledComponents: Readable<ReadonlyArray<EnabledComponent> | undefined> = list

/** Starts following the list; the returned function stops. */
export const watchComponents = (deps: AppDeps): (() => void) => {
  setAppDeps(deps)
  const observer = new QueryObserver(deps.queryClient, enabledComponentsQuery)
  let started = false
  let cancel: (() => void) | undefined
  const stop = observer.subscribe((result) => {
    if (result.data === undefined) return
    list.set(result.data)
    if (started || result.data.length === 0) return
    started = true
    // The runtime, and the editor's host of component blocks it draws through.
    cancel = whenIdle(
      () =>
        void loadPart(() => import("./places.tsx")).then((places) =>
          provideComponentBlockHost(places.createComponentBlockHost()),
        ),
    )
  })
  return () => {
    cancel?.()
    stop()
    list.set(undefined)
  }
}
