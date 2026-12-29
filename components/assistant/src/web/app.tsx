/**
 * What every part of the assistant's interface shares: the component's context, its words in the
 * reader's language, and its queries on the app's cache, read with `useAssistant()`.
 */
import type { WebContext } from "@audit/component-sdk/web"
import { useComponent } from "@audit/component-sdk/web/solid"
import {
  type QueryKey,
  QueryObserver,
  type QueryObserverOptions,
  type QueryObserverResult,
} from "@tanstack/query-core"
import { createEffect, createSignal, onCleanup, untrack } from "solid-js"
import type { Word } from "./i18n.ts"
import { loadedWords, loadWords } from "./words.ts"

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

export type Translate = (key: Word, values?: Readonly<Record<string, string | number>>) => string

export interface Assistant {
  readonly context: WebContext
  readonly t: Translate
  /** A number in the reader's language. */
  readonly number: (value: number) => string
}

/**
 * Its words, `{name}` filled from `values`. The language changed since its places loaded (the app
 * draws itself again): the new words load, and the last ones stand in until then.
 */
export const translator = (context: WebContext): Translate => {
  if (loadedWords()?.locale !== context.locale) void loadWords(context.locale)
  return (key, values) => {
    const text = loadedWords()?.words[key] ?? key
    return values === undefined
      ? text
      : text.replaceAll(/\{(\w+)\}/g, (whole, name: string) =>
          name in values ? String(values[name]) : whole,
        )
  }
}

export const useAssistant = (): Assistant => {
  const context = useComponent()
  const format = new Intl.NumberFormat(context.locale)
  return { context, t: translator(context), number: (value) => format.format(value) }
}
