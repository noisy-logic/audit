/**
 * Shared by the sign-in tests: a browser with its own cookies, network and user agent; live
 * connections over `/rpc` and `/collab`; and the owner's steps of a provider switch.
 */
import { expect } from "bun:test"
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider"
import * as Y from "yjs"

export const freePort = (): number => {
  const probe = Bun.serve({ port: 0, fetch: () => new Response() })
  const port = probe.port ?? 0
  probe.stop(true)
  return port
}

let addresses = 0

/** A browser: cookies kept and dropped as `Set-Cookie` says, on its own network (trusted proxy). */
export class Browser {
  readonly cookies = new Map<string, string>()
  readonly ip: string
  constructor(
    readonly origin: string,
    readonly userAgent = "Mozilla/5.0 (X11; Linux x86_64) Chrome/150.0.0.0",
  ) {
    addresses++
    this.ip = `203.0.113.${addresses % 250}`
  }

  cookie(): string {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ")
  }

  keep(response: Response) {
    for (const header of response.headers.getSetCookie()) {
      const [pair = ""] = header.split(";")
      const index = pair.indexOf("=")
      const name = pair.slice(0, index)
      const value = pair.slice(index + 1)
      if (/max-age=0/i.test(header) || value === "") this.cookies.delete(name)
      else this.cookies.set(name, value)
    }
  }

  headers(extra: Record<string, string> = {}): Record<string, string> {
    return {
      origin: this.origin,
      "user-agent": this.userAgent,
      "x-forwarded-for": this.ip,
      ...(this.cookies.size === 0 ? {} : { cookie: this.cookie() }),
      ...extra,
    }
  }

  async send(method: string, path: string, body?: unknown, extra: Record<string, string> = {}) {
    const response = await fetch(`${this.origin}${path}`, {
      method,
      redirect: "manual",
      headers: this.headers(
        body === undefined ? extra : { ...extra, "content-type": "application/json" },
      ),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    this.keep(response)
    return response
  }

  async json<A = Record<string, unknown>>(
    method: string,
    path: string,
    body?: unknown,
    extra?: Record<string, string>,
  ) {
    const response = await this.send(method, path, body, extra)
    const text = await response.text()
    return { status: response.status, body: (text === "" ? null : JSON.parse(text)) as A }
  }

  async signIn(email: string, password: string) {
    return this.json("POST", "/api/auth/sign-in/email", { email, password })
  }

  /** A proof for `action`, as the `Reauth-Proof` header; empty when refused. */
  async proof(action: string, body: Record<string, string> = {}): Promise<Record<string, string>> {
    const answer = await this.json<{ proof?: string }>("POST", "/api/auth/reauthenticate", {
      action,
      ...body,
    })
    return answer.body?.proof === undefined ? {} : { "reauth-proof": answer.body.proof }
  }

  /**
   * Installs (or updates to) a package of the bundled folder as the owner does: inspected first,
   * then installed with its hash and every permission it asks for accepted.
   */
  async installBundled(file: string, proof: Record<string, string>) {
    const name = file.slice(file.lastIndexOf("/") + 1)
    const inspected = await this.json<{
      sha256: string
      permissions: ReadonlyArray<{ permission: string }>
    }>("POST", "/api/admin/components/inspect", { file: name })
    return this.json(
      "POST",
      "/api/admin/components/install",
      {
        file: name,
        sha256: inspected.body.sha256,
        permissions: inspected.body.permissions.map((entry) => entry.permission),
      },
      proof,
    )
  }

  /** Whether the session works for the API: the status of `GET /api/me`. */
  async me() {
    return (await this.send("GET", "/api/me")).status
  }
}

/** A live-update subscription over `/rpc`; `closed` settles when the server ends it. */
export const subscribe = async (browser: Browser) => {
  const socket = new WebSocket(`${browser.origin.replace("http", "ws")}/rpc`, {
    headers: browser.headers(),
  } as Bun.WebSocketOptions)
  const hello = Promise.withResolvers<boolean>()
  const closed = Promise.withResolvers<number>()
  let open = true
  socket.addEventListener("open", () =>
    socket.send(
      JSON.stringify({
        _tag: "Request",
        id: "1",
        tag: "realtime.subscribe",
        payload: { scopes: ["workspace"] },
        headers: [],
      }),
    ),
  )
  socket.addEventListener("message", (message) => {
    const data = JSON.parse(String(message.data)) as { _tag: string }
    if (data._tag === "Chunk") {
      hello.resolve(true)
      socket.send(JSON.stringify({ _tag: "Ack", requestId: "1" }))
    }
    if (data._tag === "Exit") hello.resolve(false)
  })
  socket.addEventListener("close", (event) => {
    open = false
    hello.resolve(false)
    closed.resolve(event.code)
  })
  return {
    accepted: await hello.promise,
    closed: closed.promise,
    isOpen: () => open,
    close: () => socket.close(),
  }
}

/** A co-editing connection to `docId`. */
export const coEdit = (browser: Browser, docId: string) => {
  const cookie = browser.cookie()
  const extra = browser.headers()
  const socket = new HocuspocusProviderWebsocket({
    url: `${browser.origin.replace("http", "ws")}/collab`,
    WebSocketPolyfill: class extends WebSocket {
      constructor(address: string | URL) {
        super(address, { headers: { ...extra, cookie } } as Bun.WebSocketOptions)
      }
    },
  })
  const document = new Y.Doc()
  const provider = new HocuspocusProvider({
    websocketProvider: socket,
    name: `doc:${docId}`,
    document,
  })
  provider.attach()
  const authenticated = Promise.withResolvers<boolean>()
  const closed = Promise.withResolvers<number>()
  provider.on("authenticated", () => authenticated.resolve(true))
  provider.on("authenticationFailed", () => authenticated.resolve(false))
  provider.on("close", ({ event }: { event: { code: number } }) => closed.resolve(event.code))
  return {
    document,
    authenticated: authenticated.promise,
    closed: closed.promise,
    type: (text: string) =>
      document.transact(() => {
        const fragment = document.getXmlFragment("default")
        const paragraph = new Y.XmlElement("paragraph")
        paragraph.insert(0, [new Y.XmlText(text)])
        fragment.insert(fragment.length, [paragraph])
      }),
    destroy: () => {
      provider.destroy()
      socket.destroy()
    },
  }
}

/** Resolves `promise`, or `"pending"` after `ms`. */
export const within = <A>(promise: Promise<A>, ms: number) =>
  Promise.race([promise, Bun.sleep(ms).then(() => "pending" as const)])

/** The owner's switch: save the draft, test it, activate. Each answer, for the test to check. */
export const switchProvider = async (
  owner: Browser,
  provider: string,
  options: {
    readonly settings?: Record<string, unknown>
    readonly linkByEmail?: boolean
    readonly mfaByProvider?: boolean
    readonly test:
      | { _tag: "Credentials"; email: string; password: string }
      | { _tag: "NewPassword"; password: string }
    /** A fresh `Reauth-Proof` header for `auth.settings`. */
    readonly confirm: () => Promise<Record<string, string>>
  },
) => {
  const saved = await owner.json<{ digest: string }>(
    "PUT",
    `/api/auth/providers/${provider}/settings`,
    {
      settings: options.settings ?? {},
      ...(options.linkByEmail === undefined ? {} : { linkByEmail: options.linkByEmail }),
      ...(options.mfaByProvider === undefined ? {} : { mfaByProvider: options.mfaByProvider }),
    },
    await options.confirm(),
  )
  expect(saved.status).toBe(200)
  const tested = await owner.json("POST", `/api/auth/providers/${provider}/test`, options.test)
  const activated = await owner.json(
    "POST",
    `/api/auth/providers/${provider}/activate`,
    { digest: saved.body.digest },
    await options.confirm(),
  )
  return { saved, tested, activated }
}

/** The app's callback path a redirect flow comes back to, from its authorization URL. */
export const callbackPath = (authorizationUrl: string) =>
  new URL(new URL(authorizationUrl).searchParams.get("redirect_uri") ?? "").pathname
