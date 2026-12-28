/**
 * What every part of the graph's interface shares: the component's context, its routes, its texts
 * in the reader's language, numbers in their format, the theme and whether they asked for less
 * motion. Read with `useGraph()` under `GraphScope`, which waits for the texts (English is at hand
 * at once).
 */
import type { WebContext } from "@audit/component-sdk/web"
import { useComponent } from "@audit/component-sdk/web/solid"
import {
  type QueryKey,
  QueryObserver,
  type QueryObserverOptions,
  type QueryObserverResult,
} from "@tanstack/query-core"
import {
  createContext,
  createEffect,
  createResource,
  createSignal,
  type JSX,
  onCleanup,
  Show,
  untrack,
  useContext,
} from "solid-js"
import { type GraphApi, graphApi } from "./api.ts"
import { loadTable, type Translate, translator } from "./i18n.ts"

/**
 * A query followed as a signal. It never suspends: a part reads `data` and shows its own
 * placeholder while it is `undefined`.
 */
export const createQuery = <T, K extends QueryKey>(
  context: WebContext,
  options: () => QueryObserverOptions<T, Error, T, T, K>,
): (() => QueryObserverResult<T, Error>) => {
  const observer = new QueryObserver<T, Error, T, T, K>(context.queryClient, untrack(options))
  const optimistic = (next: QueryObserverOptions<T, Error, T, T, K>) =>
    observer.getOptimisticResult(context.queryClient.defaultQueryOptions(next))
  const [result, setResult] = createSignal(optimistic(untrack(options)), { equals: false })
  onCleanup(observer.subscribe((next) => setResult(() => next)))
  createEffect(() => {
    const next = options()
    observer.setOptions(next)
    setResult(() => optimistic(next))
  })
  return result
}

/** A `Readable` of the app followed as a signal. */
const follow = <T,>(readable: {
  readonly get: () => T
  readonly subscribe: (listener: () => void) => () => void
}) => {
  const [value, setValue] = createSignal(readable.get())
  onCleanup(readable.subscribe(() => setValue(() => readable.get())))
  return value
}

export interface GraphApp {
  readonly context: WebContext
  readonly api: GraphApi
  readonly t: Translate
  /** A count in the reader's format: 2,000 or 2.000. */
  readonly count: (value: number) => string
  readonly theme: () => "light" | "dark"
  readonly reducedMotion: () => boolean
  /** Opens an app path here, or in a new browser tab. */
  readonly open: (href: string, newTab: boolean) => void
}

const AppContext = createContext<GraphApp>()

export const useGraph = (): GraphApp => {
  const app = useContext(AppContext)
  if (app === undefined) throw new Error("useGraph is called outside GraphScope")
  return app
}

/** Query keys of the graph's own requests, under its id. */
export const keys = {
  all: ["graph"] as const,
  graph: (params: Readonly<Record<string, string | undefined>>) =>
    ["graph", "graph", params] as const,
  types: ["graph", "types"] as const,
  folders: (projectId: string | null) => ["graph", "folders", projectId] as const,
  layouts: (projectId: string | null) => ["graph", "layouts", projectId] as const,
  layout: (id: string) => ["graph", "layout", id] as const,
}

/** The graph's shared parts; its children show once the reader's texts have loaded. */
export const GraphScope = (props: { readonly children: JSX.Element }) => {
  const context = useComponent()
  const api = graphApi({
    locale: context.locale,
    fetch: (path, init) => context.api.fetch(path, init),
    onRealtime: context.onRealtime,
  })
  const [table] = createResource(() => context.locale, loadTable)
  const theme = follow(context.theme)
  // Whether the person asked the system for less motion, followed live.
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)")
  const [reduced, setReduced] = createSignal(motion.matches)
  const onMotion = () => setReduced(motion.matches)
  motion.addEventListener("change", onMotion)
  onCleanup(() => motion.removeEventListener("change", onMotion))
  const numbers = new Intl.NumberFormat(context.locale)
  const app = (t: Translate): GraphApp => ({
    context,
    api,
    t,
    count: (value) => numbers.format(value),
    theme,
    reducedMotion: reduced,
    open: (href, newTab) => {
      if (newTab) window.open(href, "_blank", "noopener")
      else context.open(href)
    },
  })
  return (
    <Show when={table()}>
      {(loaded) => (
        <AppContext.Provider value={app(translator(loaded()))}>
          {props.children}
        </AppContext.Provider>
      )}
    </Show>
  )
}
