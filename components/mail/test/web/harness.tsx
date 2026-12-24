/**
 * Mail's pages in a stand-in app: the runtime the app publishes (`useHost` and the page parts),
 * a host whose `fetch` answers from routes the test sets, realtime events the test sends, and the
 * toasts the page shows. Import `../../../../apps/web/test/dom.ts` before this file.
 */
import { RUNTIME_KEY, type ComponentRuntime, type WebHost } from "@audit/component-sdk/web"
import { TooltipProvider } from "@audit/ui/tooltip.tsx"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render } from "@testing-library/react"
import { type ReactNode, Suspense } from "react"
import type {
  Account,
  Draft,
  Folder,
  Message,
  MessageSummary,
  ThreadSummary,
} from "../../src/web/types.ts"

export interface Call {
  readonly method: string
  readonly path: string
  readonly body: unknown
}

/** Answers a request; `"drop"` rejects it as a dropped connection does. */
export type Route = (call: Call) => Response | "drop" | Promise<Response | "drop">

export interface Toast {
  readonly kind: "success" | "error"
  readonly message: string
  readonly action?: { readonly label: string; readonly run: () => void }
}

export const json = (body: unknown, status = 200) => Response.json(body, { status })

export const refusal = (status: number, code: string, message = "") =>
  json({ error: { code, message } }, status)

export class FakeHost {
  readonly calls: Array<Call> = []
  readonly toasts: Array<Toast> = []
  readonly navigations: Array<string> = []
  readonly routes = new Map<string, Route>()
  private readonly listeners = new Map<string, Set<(data: unknown) => void>>()
  locale = "en"

  /** Answers `METHOD /path` (without the query); a later call replaces an earlier one. */
  on(method: string, path: string, route: Route): this {
    this.routes.set(`${method} ${path}`, route)
    return this
  }

  emit(topic: string, data: unknown): void {
    for (const listener of this.listeners.get(topic) ?? []) listener(data)
  }

  callsTo(method: string, path: string): ReadonlyArray<Call> {
    return this.calls.filter((call) => call.method === method && call.path.split("?")[0] === path)
  }

  readonly host: WebHost = {
    id: "mail",
    get locale() {
      return fake.locale
    },
    timezone: "UTC",
    user: { id: "u1", name: "Ana Souza", role: "member" },
    fetch: async (path, init) => {
      const method = init?.method ?? "GET"
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined
      const bare = path.split("?")[0]!
      const call = { method, path, body }
      this.calls.push(call)
      const route = this.routes.get(`${method} ${bare}`)
      const answer = route === undefined ? refusal(404, "not_found") : await route(call)
      if (answer === "drop") throw new TypeError("Failed to fetch")
      return answer
    },
    apiUrl: (path) => `/api/components/mail${path}`,
    href: (path) => `/x/mail${path}`,
    navigate: (path) => {
      this.navigations.push(path)
    },
    toast: {
      success: (message, action) => {
        this.toasts.push(
          action === undefined
            ? { kind: "success", message }
            : { kind: "success", message, action },
        )
      },
      error: (message) => {
        this.toasts.push({ kind: "error", message })
      },
    },
    onRealtime: (topic, handler) => {
      const set = this.listeners.get(topic) ?? new Set()
      set.add(handler)
      this.listeners.set(topic, set)
      return () => set.delete(handler)
    },
  }
}

// The host object reads the locale from the current fake.
let fake: FakeHost

/** A fresh host published as the app publishes it. */
export const installHost = (): FakeHost => {
  fake = new FakeHost()
  const runtime: ComponentRuntime = {
    modules: {},
    useHost: () => fake.host,
    layout: {
      PageHeader: ({ title, description, actions }) => (
        <header>
          <h1>{title}</h1>
          {description}
          {actions}
        </header>
      ),
      SettingsCard: ({ title, description, children, footer, footerNote }) => (
        <section aria-label={title}>
          <h2>{title}</h2>
          {description}
          {children}
          {footerNote}
          {footer}
        </section>
      ),
      EmptyState: ({ title, description, action }) => (
        <div>
          <p>{title}</p>
          {description !== undefined && <p>{description}</p>}
          {action}
        </div>
      ),
      LoadingRows: () => <div aria-busy="true">Loading</div>,
    },
  }
  Object.defineProperty(globalThis, RUNTIME_KEY, { value: runtime, configurable: true })
  return fake
}

export const renderPage = (ui: ReactNode) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return {
    client,
    ...render(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <Suspense fallback={<p>Suspended</p>}>{ui}</Suspense>
        </TooltipProvider>
      </QueryClientProvider>,
    ),
  }
}

export const LIMITS = { attachmentBytes: 25 * 1024 * 1024, recipients: 100, undoMs: 10_000 }

export const account = (overrides: Partial<Account> = {}): Account => ({
  id: "a1a1a1a1-0000-4000-8000-000000000001",
  email: "ana@example.com",
  displayName: "Ana Souza",
  username: "ana@example.com",
  imap: { host: "imap.example.com", port: 993, security: "tls" },
  smtp: { host: "smtp.example.com", port: 465, security: "tls" },
  sentCopy: "append",
  state: "ok",
  lastError: null,
  lastSyncAt: new Date().toISOString(),
  createdAt: "2026-01-01T00:00:00.000Z",
  deletesPermanently: false,
  signature: "",
  remoteImages: "ask",
  ...overrides,
})

export const INBOX: Folder = {
  id: "f1f1f1f1-0000-4000-8000-000000000001",
  accountId: account().id,
  path: "INBOX",
  name: "INBOX",
  role: "inbox",
  selectable: true,
  total: 3,
  unread: 2,
  historyComplete: true,
}

export const ARCHIVE: Folder = {
  ...INBOX,
  id: "f1f1f1f1-0000-4000-8000-000000000002",
  path: "Archive",
  name: "Archive",
  role: "archive",
  unread: 0,
}

export const summary = (n: number, overrides: Partial<MessageSummary> = {}): MessageSummary => ({
  id: `0000000${n}-0000-4000-8000-00000000000${n}`,
  accountId: account().id,
  folderId: INBOX.id,
  threadId: `1000000${n}-0000-4000-8000-00000000000${n}`,
  subject: `Subject ${n}`,
  from: { name: `Sender ${n}`, address: `sender${n}@example.org` },
  to: [{ name: "Ana Souza", address: "ana@example.com" }],
  cc: [],
  date: new Date(Date.UTC(2026, 11, 20 - n, 9)).toISOString(),
  receivedAt: new Date(Date.UTC(2026, 11, 20 - n, 9)).toISOString(),
  seen: n !== 1,
  flagged: false,
  answered: false,
  hasAttachments: false,
  snippet: `Snippet ${n}`,
  size: 1000,
  ...overrides,
})

export const thread = (message: MessageSummary): ThreadSummary => ({
  threadId: message.threadId,
  accountId: message.accountId,
  folderId: message.folderId,
  subject: message.subject,
  latest: message,
  messageCount: 1,
  unreadCount: message.seen ? 0 : 1,
  flagged: message.flagged,
  participants: [message.from],
})

export const fullMessage = (
  message: MessageSummary,
  overrides: Partial<Message> = {},
): Message => ({
  ...message,
  bcc: [],
  replyTo: [],
  attachments: [],
  bodyAvailable: true,
  document: "<!doctype html><p>stored</p>",
  remoteImages: 0,
  blockedImages: 0,
  imagesAllowed: false,
  sender: { address: message.from.address, verified: false, imagesAlways: false },
  ...overrides,
})

export const draft = (overrides: Partial<Draft> = {}): Draft => ({
  id: "d1d1d1d1-0000-4000-8000-000000000001",
  accountId: account().id,
  state: "draft",
  to: [],
  cc: [],
  bcc: [],
  subject: "",
  text: "",
  mode: null,
  sourceMessageId: null,
  attachments: [],
  sendAt: null,
  sentAt: null,
  rejected: [],
  lastError: null,
  createdAt: "2026-12-20T09:00:00.000Z",
  updatedAt: "2026-12-20T09:00:00.000Z",
  ...overrides,
})

/** A mailbox with one account, its inbox and archive, and `messages` in the inbox. */
export const mailbox = (server: FakeHost, messages: ReadonlyArray<MessageSummary>) => {
  let inbox = [...messages]
  server
    .on("GET", "/accounts", () => json({ accounts: [account()], limits: LIMITS }))
    .on("GET", `/accounts/${account().id}/folders`, () => json({ folders: [INBOX, ARCHIVE] }))
    .on("GET", `/folders/${INBOX.id}/threads`, () =>
      json({ threads: inbox.map(thread), nextCursor: null }),
    )
    .on("GET", `/folders/${ARCHIVE.id}/threads`, () => json({ threads: [], nextCursor: null }))
    .on("GET", "/unread", () => json({ count: inbox.filter((m) => !m.seen).length, byAccount: [] }))
    .on("GET", "/drafts", () => json({ drafts: [] }))
  for (const message of messages) {
    server.on("GET", `/messages/${message.id}`, () => json({ message: fullMessage(message) }))
    server.on("GET", `/threads/${message.threadId}`, () =>
      json({ threadId: message.threadId, accountId: message.accountId, messages: [message] }),
    )
  }
  return {
    /** Replaces what the inbox holds on the server. */
    set: (next: ReadonlyArray<MessageSummary>) => {
      inbox = [...next]
    },
  }
}
