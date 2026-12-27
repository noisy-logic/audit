/**
 * What every part of Mail's interface shares: the component's context as Mail's host, its texts in
 * the reader's language, the queries on the app's cache and the live updates. Read with
 * `useMail()` under `MailScope`, which waits for the texts (English is at hand at once).
 */
import type { WebContext } from "@audit/component-sdk/web"
import { useComponent } from "@audit/component-sdk/web/solid"
import {
  type DefaultError,
  type InfiniteData,
  InfiniteQueryObserver,
  type InfiniteQueryObserverOptions,
  type InfiniteQueryObserverResult,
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
import { type AccountsAnswer, accountsQuery } from "./api.ts"
import type { MailHost } from "./host.ts"
import { loadTable, translator, type Translate } from "./i18n.ts"
import { watchMail } from "./live.ts"

/** Mail's host, made of the component's context. */
export const hostOf = (context: WebContext): MailHost => ({
  locale: context.locale,
  fetch: (path, init) => context.api.fetch(path, init),
  apiUrl: (path) => context.api.url(path),
  toast: {
    success: (title, action) =>
      context.toast({
        title,
        tone: "success",
        ...(action === undefined ? {} : { action: { label: action.label, onClick: action.run } }),
      }),
    error: (title) => context.toast({ title, tone: "error" }),
  },
  onRealtime: context.onRealtime,
})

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

/** A paged query followed as a signal, like `createQuery`. */
export const createInfiniteQuery = <T, K extends QueryKey, P>(
  context: WebContext,
  options: () => InfiniteQueryObserverOptions<T, DefaultError, InfiniteData<T, P>, K, P>,
): {
  readonly result: () => InfiniteQueryObserverResult<InfiniteData<T, P>, DefaultError>
  readonly observer: InfiniteQueryObserver<T, DefaultError, InfiniteData<T, P>, K, P>
} => {
  const observer = new InfiniteQueryObserver<T, DefaultError, InfiniteData<T, P>, K, P>(
    context.queryClient,
    untrack(options),
  )
  const [result, setResult] = createSignal(observer.getCurrentResult(), { equals: false })
  onCleanup(observer.subscribe((next) => setResult(() => next)))
  createEffect(() => {
    observer.setOptions(options())
    setResult(() => observer.getCurrentResult())
  })
  return { result, observer }
}

export interface MailApp {
  readonly context: WebContext
  readonly host: MailHost
  readonly t: Translate
  /** The person's accounts and Mail's limits; `undefined` while loading. */
  readonly accounts: () => QueryObserverResult<AccountsAnswer, Error>
}

const AppContext = createContext<MailApp>()

export const useMail = (): MailApp => {
  const app = useContext(AppContext)
  if (app === undefined) throw new Error("useMail is called outside MailScope")
  return app
}

/** Mail's shared parts; its children show once the reader's texts have loaded. */
export const MailScope = (props: { readonly children: JSX.Element }) => {
  const context = useComponent()
  const host = hostOf(context)
  const [table] = createResource(() => context.locale, loadTable)
  const accounts = createQuery(context, () => ({ ...accountsQuery(host), staleTime: 30_000 }))
  return (
    <Show when={table()}>
      {(loaded) => {
        const t = translator(loaded(), context.locale)
        onCleanup(watchMail(host, context.queryClient, t))
        return (
          <AppContext.Provider value={{ context, host, t, accounts }}>
            {props.children}
          </AppContext.Provider>
        )
      }}
    </Show>
  )
}

/** Whether the screen is narrower than `query` says, followed live. */
export const createMedia = (query: string): (() => boolean) => {
  const media = matchMedia(query)
  const [matches, setMatches] = createSignal(media.matches)
  const change = () => setMatches(media.matches)
  media.addEventListener("change", change)
  onCleanup(() => media.removeEventListener("change", change))
  return matches
}
