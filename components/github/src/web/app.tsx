/**
 * What every place of GitHub's interface shares: the component's context, its texts in the
 * reader's language, queries on the app's cache, and the shapes its routes answer. Read with
 * `useGitHub()` under `GitHubScope`, which waits for the texts (English is at hand at once).
 */
import { ComponentApiError, type WebContext } from "@audit/component-sdk/web"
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
import { loadTable, type TextKey, translator, type Translate } from "./i18n.ts"

export interface GitHubApp {
  readonly context: WebContext
  readonly t: Translate
}

const AppContext = createContext<GitHubApp>()

export const useGitHub = (): GitHubApp => {
  const app = useContext(AppContext)
  if (app === undefined) throw new Error("useGitHub is called outside GitHubScope")
  return app
}

/** GitHub's shared parts; its children show once the reader's texts have loaded. */
export const GitHubScope = (props: { readonly children: JSX.Element }) => {
  const context = useComponent()
  const [table] = createResource(() => context.locale, loadTable)
  return (
    <Show when={table()}>
      {(loaded) => (
        <AppContext.Provider value={{ context, t: translator(loaded()) }}>
          {props.children}
        </AppContext.Provider>
      )}
    </Show>
  )
}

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

/** What a failed request says to the person: the server's message, else a plain failure. */
export const messageOf = (error: unknown, t: Translate) =>
  error instanceof ComponentApiError && error.message !== "" ? error.message : t("failed")

/** The text for an error code a flow came back with (`?error=taken`), or a plain failure. */
export const flowError = (code: string, t: Translate) => t(FLOW_ERRORS[code] ?? "failed")

const FLOW_ERRORS: Readonly<Record<string, TextKey>> = {
  state: "error_state",
  code: "error_code",
  access_denied: "error_access_denied",
  taken: "error_taken",
  github: "error_github",
  forbidden: "error_forbidden",
  app: "error_app",
  conversion: "error_conversion",
  owner: "error_owner",
  installation: "error_installation",
}

/** The web address of a GitHub host, for links to its pages. */
export const webOf = (host: string) =>
  host === "github.com" ? "https://github.com" : `https://${host}`

/** A date as the reader writes it, in their zone. */
export const dateText = (context: WebContext, iso: string) =>
  new Intl.DateTimeFormat(context.locale, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: context.timeZone,
  }).format(new Date(iso))

/** How long ago, in the reader's words ("3 days ago"). */
export const agoText = (context: WebContext, iso: string, now = Date.now()) => {
  const seconds = Math.round((Date.parse(iso) - now) / 1000)
  const format = new Intl.RelativeTimeFormat(context.locale, { numeric: "auto" })
  const steps: ReadonlyArray<readonly [Intl.RelativeTimeFormatUnit, number]> = [
    ["year", 31_536_000],
    ["month", 2_592_000],
    ["week", 604_800],
    ["day", 86_400],
    ["hour", 3600],
    ["minute", 60],
  ]
  for (const [unit, size] of steps) {
    if (Math.abs(seconds) >= size) return format.format(Math.round(seconds / size), unit)
  }
  return format.format(0, "minute")
}

// --- What the routes answer ------------------------------------------------------------------

export type Mode = "webhooks" | "delivery_log" | "polling" | "none"

export interface AdminView {
  readonly hosts: ReadonlyArray<string>
  readonly apps: ReadonlyArray<{
    readonly id: string
    readonly host: string
    readonly slug: string
    readonly owner: string
    readonly ownerType: string
    readonly public: boolean
    readonly url: string
    readonly events: {
      readonly mode: Mode
      readonly healthy: boolean
      readonly lastError: string | null
      readonly lastErrorAt: string | null
    }
    readonly installations: ReadonlyArray<{
      readonly id: number
      readonly account: string
      readonly accountType: string
      readonly suspended: boolean
      readonly confirmed: boolean
    }>
  }>
}

export interface Delivery {
  readonly id: string
  readonly event: string
  readonly source: "webhook" | "log"
  readonly receivedAt: string
  readonly attempts: number
  readonly state: "handled" | "waiting" | "failing"
  readonly error: string | null
}

export interface MeView {
  readonly mayConnect: boolean
  readonly apps: ReadonlyArray<{
    readonly id: string
    readonly host: string
    readonly owner: string
  }>
  readonly accounts: ReadonlyArray<{
    readonly app: string
    readonly host: string | null
    readonly login: string
    readonly connectedAt: string
  }>
}

export type PauseReason =
  | "not_connected"
  | "github_access"
  | "task_access"
  | "delegation"
  | "no_column"

export interface TrackedItem {
  readonly url: string
  readonly host: string
  readonly repository: number
  readonly number: number
}

/**
 * An item a task tracks, as the reader may see it: one they may not see is only its id, so they
 * learn nothing of it, not even its address.
 */
export type TaskItem =
  | { readonly id: string; readonly visible: false }
  | {
      readonly id: string
      readonly visible: true
      readonly url: string
      readonly private: boolean
      readonly trackedBy: string
      /** Its tracker agreed that the task may take its title and assignees. */
      readonly shared: boolean
    }

export interface TrackingView {
  readonly paused: PauseReason | null
  readonly items: ReadonlyArray<TaskItem>
  readonly suggestions: ReadonlyArray<TrackedItem>
}

export const keys = {
  admin: ["github", "admin"] as const,
  deliveries: (app: string) => ["github", "deliveries", app] as const,
  me: ["github", "me"] as const,
  projects: ["github", "projects"] as const,
  tracking: (taskId: string) => ["github", "tracking", taskId] as const,
  audience: (taskId: string) => ["github", "audience", taskId] as const,
  previews: (urls: ReadonlyArray<string>) => ["github", "previews", ...urls] as const,
}
