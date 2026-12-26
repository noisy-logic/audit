/**
 * What the calendar's browser code needs from the app it runs in: its own routes, the reader's
 * language, notices, the clipboard and live updates. The interface that renders the calendar's
 * pages provides it.
 */
export interface CalendarHost {
  /** The reader's language, such as `pt-BR`. */
  readonly locale: string
  /** Requests `/api/components/calendar<path>`, one of the calendar's own routes. */
  readonly fetch: (path: string, init?: RequestInit) => Promise<Response>
  /**
   * The full address of one of the calendar's pages, such as `/?event=<id>` (the paths its items
   * and notifications open), for links people copy.
   */
  readonly pageUrl: (path: string) => string
  readonly toast: {
    readonly success: (message: string) => void
    readonly error: (message: string) => void
  }
  /** Puts text on the clipboard; rejects when the browser refuses. */
  readonly copy: (text: string) => Promise<void>
  /** Calls `handler` for each event the server publishes on `topic`; returns the unsubscribe. */
  readonly onRealtime: (topic: string, handler: (data: unknown) => void) => () => void
}
