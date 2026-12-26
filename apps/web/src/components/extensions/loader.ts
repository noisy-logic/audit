/**
 * Loads enabled components' web modules and stylesheets. A module URL names the package's hash
 * (`/components/<id>/<sha256>/web.js`), so an update is a new URL and never a stale copy. Each load
 * has a time limit; a failed one is forgotten, so retrying imports it again under a new URL (a
 * browser keeps a module that threw for its URL).
 */
import { t } from "@lingui/core/macro"
import type { ComponentWeb } from "@audit/component-sdk/web"
import type { EnabledComponent } from "@audit/domain/components/schema"
import { useSyncExternalStore } from "react"
import { publishRuntime } from "../../lib/extensions/runtime.ts"
import { componentLayout } from "./layout.tsx"
import { useHost } from "./host-context.tsx"

/** How long a module (with the shared modules it needs) may take to load; tests shorten it. */
export const loadLimits = { timeoutMs: 15_000 }

export type WebState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly web: ComponentWeb }
  | { readonly status: "failed"; readonly error: string }

interface Entry {
  state: WebState
  promise: Promise<ComponentWeb> | undefined
  attempts: number
}

const LOADING: WebState = { status: "loading" }
const NO_WEB: ComponentWeb = {}
const entries = new Map<string, Entry>()
const listeners = new Set<() => void>()

const notify = () => {
  for (const listener of listeners) listener()
}

const keyOf = (component: EnabledComponent) => component.web ?? `${component.id}:none`

const messageOf = (error: unknown) =>
  error instanceof Error && error.message !== "" ? error.message : String(error)

/** Rejects with `message` when `work` takes longer than the time limit. */
const withTimeout = <A>(work: Promise<A>, message: string): Promise<A> => {
  const { promise, resolve, reject } = Promise.withResolvers<A>()
  const timer = setTimeout(() => reject(new Error(message)), loadLimits.timeoutMs)
  work.then(resolve, reject).finally(() => clearTimeout(timer))
  return promise
}

const STYLE_ATTRIBUTE = "data-audit-component-style"

/**
 * Adds the component's stylesheet, replacing an older version's, and waits for it so the module
 * does not render unstyled. A stylesheet that fails leaves the component usable.
 */
const ensureStyle = (component: EnabledComponent): Promise<void> => {
  const links = document.head.querySelectorAll<HTMLLinkElement>(`link[${STYLE_ATTRIBUTE}]`)
  for (const link of links) {
    if (
      link.getAttribute(STYLE_ATTRIBUTE) === component.id &&
      link.dataset.href !== component.style
    )
      link.remove()
  }
  if (component.style === null) return Promise.resolve()
  const existing = [...links].find(
    (link) => link.isConnected && link.dataset.href === component.style,
  )
  if (existing !== undefined) return Promise.resolve()
  const link = document.createElement("link")
  link.rel = "stylesheet"
  link.href = component.style
  link.dataset.href = component.style
  link.setAttribute(STYLE_ATTRIBUTE, component.id)
  const { promise, resolve } = Promise.withResolvers<void>()
  link.addEventListener("load", () => resolve(), { once: true })
  link.addEventListener("error", () => resolve(), { once: true })
  setTimeout(resolve, loadLimits.timeoutMs)
  document.head.append(link)
  return promise
}

/** Removes the stylesheets of components that are no longer enabled. */
export const dropStyles = (enabled: ReadonlyArray<EnabledComponent>) => {
  const kept = new Set(enabled.map((component) => component.style))
  for (const link of document.head.querySelectorAll<HTMLLinkElement>(`link[${STYLE_ATTRIBUTE}]`)) {
    if (!kept.has(link.dataset.href ?? null)) link.remove()
  }
}

const importWeb = async (component: EnabledComponent, attempt: number): Promise<ComponentWeb> => {
  const url = component.web
  if (url === null) return NO_WEB
  const seconds = loadLimits.timeoutMs / 1000
  await withTimeout(
    publishRuntime(useHost, componentLayout),
    t`The app's shared modules did not load within ${seconds} seconds.`,
  )
  await ensureStyle(component)
  const href = attempt === 0 ? url : `${url}?attempt=${attempt}`
  // The URL comes from the server's list of enabled components: it cannot be static.
  const module: unknown = await withTimeout(
    import(/* @vite-ignore */ href),
    t`Its code did not load within ${seconds} seconds.`,
  )
  const web =
    typeof module === "object" && module !== null && "default" in module
      ? module.default
      : undefined
  if (typeof web !== "object" || web === null) {
    throw new Error(t`Its web module does not default-export defineWeb({ … }).`)
  }
  return web
}

/** The component's web module, loading it once; a failed load is retried on the next call. */
export const loadComponentWeb = (component: EnabledComponent): Promise<ComponentWeb> => {
  const key = keyOf(component)
  const entry = entries.get(key) ?? { state: LOADING, promise: undefined, attempts: 0 }
  entries.set(key, entry)
  if (entry.promise !== undefined) return entry.promise
  if (entry.state.status === "failed") {
    entry.state = LOADING
    notify()
  }
  const promise = importWeb(component, entry.attempts)
  entry.promise = promise
  entry.attempts += 1
  promise.then(
    (web) => {
      entry.state = { status: "ready", web }
      notify()
    },
    (error: unknown) => {
      entry.promise = undefined
      entry.state = { status: "failed", error: messageOf(error) }
      notify()
    },
  )
  return promise
}

/** The load state of a component's module; starts loading it. */
export const useComponentWeb = (component: EnabledComponent): WebState => {
  const key = keyOf(component)
  const state = useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    () => entries.get(key)?.state ?? LOADING,
  )
  if (state === LOADING && entries.get(key)?.promise === undefined) {
    // Starting a load from render is safe: it only fills the store, and notifies asynchronously.
    queueMicrotask(() => void loadComponentWeb(component).catch(() => undefined))
  }
  return state
}

/** The state already known for a component, without starting a load (for editor plugins). */
export const knownWebState = (component: EnabledComponent): WebState =>
  entries.get(keyOf(component))?.state ?? LOADING

/** Called whenever a module finishes loading or fails. */
export const onWebStateChange = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
