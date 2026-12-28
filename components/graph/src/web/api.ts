/**
 * Requests to the graph's routes (`/api/components/graph/…`) from the browser, through what the
 * interface that renders its pages gives it, and their errors.
 */
import type { Graph } from "../graph.ts"
import type { Positions } from "../layouts.ts"

/** What the graph's browser code needs from the app it runs in. */
export interface GraphHost {
  /** The reader's language, such as `pt-BR`. */
  readonly locale: string
  /** Requests `/api/components/graph<path>`, one of the graph's own routes. */
  readonly fetch: (path: string, init?: RequestInit) => Promise<Response>
  /** Calls `handler` for each event the server publishes on `topic`; returns the unsubscribe. */
  readonly onRealtime: (topic: string, handler: (data: unknown) => void) => () => void
}

/** A refused request: `status` 0 and `code` "network" when the server could not be reached. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly field?: string,
  ) {
    super(message)
  }
}

interface ErrorBody {
  readonly error?: { readonly code?: string; readonly message?: string; readonly field?: string }
}

const request = async <T>(host: GraphHost, path: string, init?: RequestInit): Promise<T> => {
  let response: Response
  try {
    response = await host.fetch(path, init)
  } catch {
    throw new ApiError(0, "network", "")
  }
  if (response.status === 204) return undefined as T
  const body = (await response.json().catch(() => null)) as (T & ErrorBody) | null
  if (!response.ok) {
    const error = body?.error
    throw new ApiError(
      response.status,
      error?.code ?? `http_${response.status}`,
      error?.message ?? "",
      error?.field,
    )
  }
  return body as T
}

const sending = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
})

/** A graph's address: `GET /graph`'s query, without empty values. */
export type GraphParams = Readonly<Record<string, string | undefined>>

export interface LayoutSummary {
  readonly id: string
  readonly projectId: string | null
  readonly name: string
  readonly filters: Readonly<Record<string, string>>
  readonly updatedAt: string
}

export interface Layout extends LayoutSummary {
  readonly positions: Positions
}

const queryOf = (params: GraphParams) => {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") search.set(key, value)
  }
  const text = search.toString()
  return text === "" ? "" : `?${text}`
}

export const graphApi = (host: GraphHost) => ({
  graph: (params: GraphParams) => request<Graph>(host, `/graph${queryOf(params)}`),
  types: () =>
    request<{
      readonly types: ReadonlyArray<string>
      readonly defaults: { readonly depth: number; readonly types: ReadonlyArray<string> }
    }>(host, "/types"),
  folders: (projectId: string | null) =>
    request<ReadonlyArray<{ readonly id: string; readonly title: string }>>(
      host,
      `/folders${queryOf({ projectId: projectId ?? undefined })}`,
    ),
  layouts: (projectId: string | null) =>
    request<ReadonlyArray<LayoutSummary>>(
      host,
      `/layouts${queryOf({ projectId: projectId ?? undefined })}`,
    ),
  layout: (id: string) => request<Layout>(host, `/layouts/${id}`),
  saveLayout: (input: {
    readonly projectId: string | null
    readonly name: string
    readonly filters: Readonly<Record<string, string>>
    readonly positions: Positions
  }) => request<{ readonly id: string }>(host, "/layouts", sending("POST", input)),
  updateLayout: (
    id: string,
    patch: {
      readonly name?: string
      readonly filters?: Readonly<Record<string, string>>
      readonly positions?: Positions
    },
  ) => request<Layout>(host, `/layouts/${id}`, sending("PUT", patch)),
  deleteLayout: (id: string) => request<void>(host, `/layouts/${id}`, { method: "DELETE" }),
})

/** The graph routes, as the interface calls them. */
export type GraphApi = ReturnType<typeof graphApi>
