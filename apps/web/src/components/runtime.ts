/**
 * Where installed components meet the app: the one component host, fed by the list of enabled
 * components, loading entry modules from their package URLs and publishing the app's shared
 * modules for Solid components the first time one loads. Nothing here runs, and none of it
 * downloads, while the workspace has no component with a web half (`startComponents` comes in its
 * own chunk, imported only then).
 */
import { RUNTIME_KEY, type ComponentRuntime } from "@audit/component-sdk/shared"
import type { EnabledComponent } from "@audit/domain/components/schema"
import { createComponentHost } from "@audit/web-core/extensions/host"
import { createWebContext } from "@audit/web-core/extensions/context"
import { setKnownComponents } from "@audit/web-core/extensions/known"
import { i18n } from "@audit/web-core/i18n"
import { sessionQuery } from "@audit/web-core/queries"
import { dependencies } from "../../package.json"
import { appDeps } from "./app-deps.ts"
import { enabledComponents } from "./watch.ts"
import { confirmDialog } from "./confirm.tsx"

let published: Promise<void> | undefined

/**
 * Publishes the shared modules with their versions; later calls return the same promise.
 * A failed load (offline) is forgotten, so the next component tries again.
 */
const publishRuntime = (): Promise<void> => {
  published ??= import("./shared-modules.ts").then(
    ({ sharedModules }) => {
      const modules: Readonly<Record<string, object>> = sharedModules
      const runtime: ComponentRuntime = {
        load: (spec) =>
          Object.hasOwn(modules, spec)
            ? Promise.resolve(modules[spec] as Readonly<Record<string, unknown>>)
            : undefined,
        versions: { "solid-js": dependencies["solid-js"] },
      }
      Object.defineProperty(globalThis, RUNTIME_KEY, { value: runtime, configurable: true })
    },
    (error: unknown) => {
      published = undefined
      throw error
    },
  )
  return published
}

const STYLE_ATTRIBUTE = "data-audit-component-style"

const stylesOf = (componentId: string) =>
  [...document.head.querySelectorAll<HTMLLinkElement>(`link[${STYLE_ATTRIBUTE}]`)].filter(
    (link) => link.getAttribute(STYLE_ATTRIBUTE) === componentId,
  )

/**
 * Adds the component's stylesheet, replacing an older version's, and waits for it so nothing
 * shows unstyled. One that fails leaves the component usable.
 */
const addStyle = (component: EnabledComponent): Promise<void> => {
  const href = component.style
  const current = stylesOf(component.id)
  for (const link of current) if (link.dataset.href !== href) link.remove()
  if (href === null || current.some((link) => link.isConnected && link.dataset.href === href))
    return Promise.resolve()
  const link = document.createElement("link")
  link.rel = "stylesheet"
  link.href = href
  link.dataset.href = href
  link.setAttribute(STYLE_ATTRIBUTE, component.id)
  const { promise, resolve } = Promise.withResolvers<void>()
  link.addEventListener("load", () => resolve(), { once: true })
  link.addEventListener("error", () => resolve(), { once: true })
  document.head.append(link)
  return promise
}

const me = () => appDeps().queryClient.getQueryData(sessionQuery.queryKey) ?? null

export const componentHost = createComponentHost({
  publishRuntime,
  // A browser keeps a module that failed for its URL: a retry asks for another URL.
  importModule: (url, attempt) =>
    import(/* @vite-ignore */ attempt === 0 ? url : `${url}?attempt=${attempt}`),
  addStyle,
  removeStyle: (componentId) => {
    for (const link of stylesOf(componentId)) link.remove()
  },
  locale: () => i18n.locale,
  context: (component, availability) =>
    createWebContext(component, availability, {
      queryClient: appDeps().queryClient,
      locale: () => i18n.locale,
      timeZone: () => me()?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
      user: () => {
        const person = me()
        return person === null
          ? null
          : { id: person.userId, name: person.displayName, role: person.role }
      },
      navigate: (path, options) => appDeps().navigate(path, options),
      confirm: confirmDialog,
    }),
})

// The editor draws the blocks of the components that are ready and available, and of no other.
componentHost.states.subscribe(() =>
  setKnownComponents(
    [...componentHost.states.get().values()].flatMap((state) =>
      state.status === "ready" && state.available ? [state.component] : [],
    ),
  ),
)

const known = enabledComponents.get()
if (known !== undefined) componentHost.sync(known)
enabledComponents.subscribe(() => {
  const components = enabledComponents.get()
  if (components === undefined) componentHost.dispose()
  else componentHost.sync(components)
})
