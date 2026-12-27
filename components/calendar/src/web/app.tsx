/**
 * What every part of the calendar's interface shares: the component's context as the calendar's
 * host, its texts in the reader's language, and its queries on the app's cache. Read with
 * `useCalendar()` under `CalendarScope`, which waits for the texts (English is at hand at once).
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
import type { CalendarListing, EventOccurrence, Invitable } from "../types.ts"
import { fetchCalendars, keys, request } from "./api.ts"
import type { CalendarHost } from "./host.ts"
import { loadTable, translator, type Translate } from "./i18n.ts"
import { watchCalendar } from "./live.ts"

/** The calendar's host, made of the component's context. */
export const hostOf = (context: WebContext): CalendarHost => ({
  locale: context.locale,
  fetch: (path, init) => context.api.fetch(path, init),
  pageUrl: (path) => new URL(context.href(path), location.origin).href,
  toast: {
    success: (title) => context.toast({ title, tone: "success" }),
    error: (title) => context.toast({ title, tone: "error" }),
  },
  copy: (text) => navigator.clipboard.writeText(text),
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

export interface CalendarApp {
  readonly context: WebContext
  readonly host: CalendarHost
  readonly t: Translate
  /** The calendars the person sees, with what they may do in each; `undefined` while loading. */
  readonly calendars: () => ReadonlyArray<CalendarListing> | undefined
  readonly calendar: (id: string) => CalendarListing | undefined
  /** Whether the person may change an occurrence, and delete it. */
  readonly canEdit: (event: EventOccurrence) => boolean
  readonly canDelete: (event: EventOccurrence) => boolean
}

const AppContext = createContext<CalendarApp>()

export const useCalendar = (): CalendarApp => {
  const app = useContext(AppContext)
  if (app === undefined) throw new Error("useCalendar is called outside CalendarScope")
  return app
}

/** The calendar's shared parts; its children show once the reader's texts have loaded. */
export const CalendarScope = (props: { readonly children: JSX.Element }) => {
  const context = useComponent()
  const host = hostOf(context)
  const [table] = createResource(() => context.locale, loadTable)
  const calendars = createQuery(context, () => ({
    queryKey: keys.calendars,
    queryFn: () => fetchCalendars(host) as Promise<ReadonlyArray<CalendarListing>>,
    staleTime: 30_000,
  }))
  onCleanup(watchCalendar(host, context.queryClient))
  const calendar = (id: string) => calendars().data?.find((candidate) => candidate.id === id)
  const app = (t: Translate): CalendarApp => ({
    context,
    host,
    t,
    calendars: () => calendars().data,
    calendar,
    canEdit: (event) => calendar(event.calendarId)?.access.edit === true,
    canDelete: (event) => {
      const access = calendar(event.calendarId)?.access
      return (
        access?.manage === true ||
        (access?.edit === true && event.createdBy !== null && event.createdBy === context.user?.id)
      )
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

/** One event as the person may see it (`GET /events/:id`); a 404 is `null`. */
export const fetchEvent = async (
  host: CalendarHost,
  eventId: string,
): Promise<EventOccurrence | null> => {
  try {
    const wire = await request<EventOccurrence>(host, `/events/${eventId}`)
    return {
      ...wire,
      occurrenceStart: new Date(wire.occurrenceStart),
      startsAt: new Date(wire.startsAt),
      endsAt: new Date(wire.endsAt),
    }
  } catch (error) {
    if (
      error instanceof Error &&
      "status" in error &&
      (error.status === 404 || error.status === 400)
    )
      return null
    throw error
  }
}

/** The events scheduled for a task or a doc. */
export const fetchLinked = async (
  host: CalendarHost,
  itemId: string,
): Promise<ReadonlyArray<EventOccurrence>> =>
  (await request<ReadonlyArray<EventOccurrence>>(host, `/linked/${itemId}`)).map((wire) => ({
    ...wire,
    occurrenceStart: new Date(wire.occurrenceStart),
    startsAt: new Date(wire.startsAt),
    endsAt: new Date(wire.endsAt),
  }))

/** Members and teams an event may invite. */
export const fetchInvitable = (host: CalendarHost): Promise<ReadonlyArray<Invitable>> =>
  request(host, "/invitable")
