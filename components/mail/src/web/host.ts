/**
 * What Mail's browser code needs from the app it runs in: its own routes, the reader's language,
 * notices and live updates. The interface that renders Mail's pages provides it.
 */
export interface MailHost {
  /** The reader's language, such as `pt-BR`. */
  readonly locale: string
  /** Requests `/api/components/mail<path>`, one of Mail's own routes. */
  readonly fetch: (path: string, init?: RequestInit) => Promise<Response>
  /** URL of one of Mail's routes, for a frame, an upload or a download. */
  readonly apiUrl: (path: string) => string
  readonly toast: {
    readonly success: (message: string, action?: ToastAction) => void
    readonly error: (message: string) => void
  }
  /** Calls `handler` for each event the server publishes on `topic`; returns the unsubscribe. */
  readonly onRealtime: (topic: string, handler: (data: unknown) => void) => () => void
}

export interface ToastAction {
  readonly label: string
  readonly run: () => void
}
