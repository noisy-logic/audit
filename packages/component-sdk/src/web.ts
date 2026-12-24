/**
 * The browser side of a component. The package's web bundle default-exports `defineWeb({ … })`. The
 * app loads it the first time one of its pages, settings panels, slash commands or doc blocks is
 * shown; navigation comes from the manifest, so an unused component costs nothing.
 *
 * A bundle must not contain its own React. The package builder replaces React, TanStack Query and
 * the UI kit (`@audit/ui/*`) with the app's copies, which the app publishes before it loads any
 * component. The rest of a component's imports are bundled.
 */
import type { ComponentType } from "react"

export interface WebHostUser {
  readonly id: string
  readonly name: string
  readonly role: "owner" | "admin" | "member" | "guest"
}

export interface WebHost {
  readonly id: string
  /** The reader's language, such as `pt-BR`. A component brings its own translations. */
  readonly locale: string
  readonly timezone: string
  readonly user: WebHostUser
  /** Requests `/api/components/<id><path>`, one of the component's own routes. */
  readonly fetch: (path: string, init?: RequestInit) => Promise<Response>
  /** URL of one of the component's routes, for an `iframe`, a link or a download. */
  readonly apiUrl: (path: string) => string
  /** App URL of one of the component's pages, for links. */
  readonly href: (path: string) => string
  /** Opens one of the component's pages. */
  readonly navigate: (path: string, options?: { readonly replace?: boolean }) => void
  readonly toast: {
    readonly success: (message: string, action?: ToastAction) => void
    readonly error: (message: string) => void
  }
  /** Calls `handler` for `host.realtime.publish` on the server. Returns the unsubscribe function. */
  readonly onRealtime: (topic: string, handler: (data: unknown) => void) => () => void
}

export interface ToastAction {
  readonly label: string
  readonly run: () => void
}

export interface ComponentPageProps {
  /** Values of `:name` segments in the page's path. */
  readonly params: Readonly<Record<string, string>>
  readonly search: URLSearchParams
}

export interface ComponentDocBlockProps {
  /** Text of the fenced code block. */
  readonly source: string
  readonly editable: boolean
  /** Replaces the text; does nothing when the block is not editable. */
  readonly onChange: (source: string) => void
}

export interface ComponentWeb {
  /** By page path, as in `contributes.pages`. */
  readonly pages?: Readonly<Record<string, ComponentType<ComponentPageProps>>>
  readonly settings?: {
    readonly workspace?: ComponentType
    readonly user?: ComponentType
  }
  /** By command id. Resolves to Markdown inserted at the cursor, or `null` to insert nothing. */
  readonly slashCommands?: Readonly<Record<string, (host: WebHost) => Promise<string | null>>>
  /** By block type. */
  readonly docBlocks?: Readonly<Record<string, ComponentType<ComponentDocBlockProps>>>
  /** Number shown beside the navigation entry; read on load and whenever `topic` is published. */
  readonly badge?: {
    readonly topic: string
    readonly count: (host: WebHost) => Promise<number>
  }
}

/** Types a component's web module; returns it unchanged. */
export const defineWeb = (web: ComponentWeb): ComponentWeb => web

/** Where the app publishes itself to component bundles. */
export const RUNTIME_KEY = "__auditComponentRuntime"

export interface ComponentRuntime {
  /** The app's copies of the shared modules, by import name. */
  readonly modules: Readonly<Record<string, Readonly<Record<string, unknown>>>>
  readonly useHost: () => WebHost
}

/** The host of the component being rendered. Call it from the component's own React components. */
export const useHost = (): WebHost => {
  const runtime = (globalThis as { [RUNTIME_KEY]?: ComponentRuntime })[RUNTIME_KEY]
  if (runtime === undefined) throw new Error("useHost needs the audit app")
  return runtime.useHost()
}
