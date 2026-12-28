/**
 * Where installed components meet the app: the one component host, fed by the list of enabled
 * components, loading entry modules from their package URLs and publishing the app's shared
 * modules (Solid, the kit…) for them. Nothing here runs, and none of it
 * downloads, while the workspace has no component with a web half (`startComponents` comes in its
 * own chunk, imported only then).
 */
import { RUNTIME_KEY, type ComponentRuntime } from "@audit/component-sdk/shared"
import type { EnabledComponent } from "@audit/domain/components/schema"
import { createComponentHost } from "@audit/web-core/extensions/host"
import { createWebContext } from "@audit/web-core/extensions/context"
import { setKnownComponents } from "@audit/web-core/extensions/known"
import { setComponentStyles } from "@audit/web-core/extensions/styles"
import { i18n } from "@audit/web-core/i18n"
import { sessionQuery } from "@audit/web-core/queries"
import { timeZone } from "@audit/web-core/time"
import { dependencies } from "../../package.json"
import { appDeps } from "./app-deps.ts"
import { enabledComponents } from "./watch.ts"
import { confirmDialog } from "./confirm.tsx"
import { richTextHost } from "./rich-text-host.tsx"
import { sharedModules } from "./shared-modules.ts"

const loaders: Readonly<Record<string, () => Promise<object>>> = sharedModules

/**
 * Where a bundle's shims find the app's modules. Each loads when a bundle first imports it, so a
 * component downloads only the kit modules it uses that no screen has loaded yet.
 */
const runtime: ComponentRuntime = {
  load: (spec) =>
    Object.hasOwn(loaders, spec)
      ? (loaders[spec]!() as Promise<Readonly<Record<string, unknown>>>)
      : undefined,
  versions: {
    "solid-js": dependencies["solid-js"],
    "@tanstack/query-core": dependencies["@tanstack/query-core"],
  },
}

const publishRuntime = (): Promise<void> => {
  Object.defineProperty(globalThis, RUNTIME_KEY, { value: runtime, configurable: true })
  return Promise.resolve()
}

const STYLE_ATTRIBUTE = "data-audit-component-style"

const stylesOf = (componentId: string) =>
  [...document.head.querySelectorAll<HTMLLinkElement>(`link[${STYLE_ATTRIBUTE}]`)].filter(
    (link) => link.getAttribute(STYLE_ATTRIBUTE) === componentId,
  )

/** Each stylesheet added, by URL, settled once it loaded (or failed). */
const loaded = new Map<string, Promise<void>>()

/**
 * Adds the component's stylesheet, replacing an older version's, and waits for it so nothing
 * shows unstyled. One that fails leaves the component usable.
 */
const addStyle = (component: EnabledComponent): Promise<void> => {
  const href = component.style
  const current = stylesOf(component.id)
  for (const link of current) if (link.dataset.href !== href) link.remove()
  if (href === null) return Promise.resolve()
  if (current.some((link) => link.isConnected && link.dataset.href === href))
    return loaded.get(href) ?? Promise.resolve()
  const link = document.createElement("link")
  link.rel = "stylesheet"
  link.href = href
  link.dataset.href = href
  link.setAttribute(STYLE_ATTRIBUTE, component.id)
  const { promise, resolve } = Promise.withResolvers<void>()
  link.addEventListener("load", () => resolve(), { once: true })
  link.addEventListener("error", () => resolve(), { once: true })
  document.head.append(link)
  loaded.set(href, promise)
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
      timeZone,
      user: () => {
        const person = me()
        return person === null
          ? null
          : { id: person.userId, name: person.displayName, role: person.role }
      },
      navigate: (path, options) => appDeps().navigate(path, options),
      confirm: confirmDialog,
      // The picker's search and dialog load the first time a component asks for one.
      pickItem: (options) =>
        import("./pick-item.tsx").then((module) => module.pickItem(options, appDeps().owner)),
      overlay: (slot, context) =>
        import("./overlay.ts").then((module) => module.showOverlay(slot, context, appDeps().owner)),
      richText: richTextHost(() => appDeps().owner),
    }),
})

setComponentStyles(componentHost.style)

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
