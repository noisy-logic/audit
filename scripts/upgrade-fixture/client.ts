/**
 * A signed-in person talking to the JSON API, as the web app does: the session cookie and the
 * `Origin` header the CSRF check wants. Shared by the fixture generator (against the released
 * version) and the upgrade assertions (against this build).
 *
 * A session given an address sends it as `X-Forwarded-For`, which a server with `TRUST_PROXY=true`
 * takes as the client: each person then has their own sign-in limits and network, as separate
 * browsers would.
 */

export interface Reply {
  readonly status: number
  readonly body: unknown
}

export class Session {
  private cookie = ""

  constructor(
    readonly origin: string,
    readonly email: string,
    readonly address?: string,
  ) {}

  private headers(extra: Record<string, string> = {}) {
    return {
      origin: this.origin,
      cookie: this.cookie,
      ...(this.address === undefined ? {} : { "x-forwarded-for": this.address }),
      ...extra,
    }
  }

  /** The `name=value` pair of a cookie this session holds, if any. */
  cookieNamed(name: string): string | undefined {
    return this.cookie.split("; ").find((pair) => pair.startsWith(`${name}=`))
  }

  /** Every cookie this session holds, as a `Cookie` header. */
  get cookies(): string {
    return this.cookie
  }

  /** Presents these cookies (a `Cookie` header kept from another run) from now on. */
  presentCookies(header: string) {
    this.cookie = header
  }

  private keep(response: Response) {
    const cookies = response.headers.getSetCookie().map((value) => value.split(";")[0] ?? "")
    if (cookies.length === 0) return
    const jar = new Map(
      [...this.cookie.split("; "), ...cookies]
        .filter((pair) => pair.includes("="))
        .map((pair) => [pair.slice(0, pair.indexOf("=")), pair] as const),
    )
    // A cookie set to an empty value is the server clearing it.
    this.cookie = [...jar.values()].filter((pair) => pair.indexOf("=") < pair.length - 1).join("; ")
  }

  /** Any request; never throws on a status, so callers can probe for 403 and 404. */
  async send(method: string, path: string, payload?: unknown): Promise<Reply> {
    const response = await fetch(`${this.origin}${path}`, {
      method,
      headers: this.headers(payload === undefined ? {} : { "content-type": "application/json" }),
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
    })
    this.keep(response)
    const text = await response.text()
    let body: unknown = text
    try {
      body = text.length === 0 ? null : JSON.parse(text)
    } catch {
      // not JSON: keep the text
    }
    return { status: response.status, body }
  }

  /** A request that must succeed; returns the decoded body. */
  async call<T>(method: string, path: string, payload?: unknown): Promise<T> {
    const reply = await this.send(method, path, payload)
    if (reply.status < 200 || reply.status > 299) {
      throw new Error(
        `${this.email}: ${method} ${path} answered ${reply.status}: ${JSON.stringify(reply.body)}`,
      )
    }
    return reply.body as T
  }

  /** A request that must succeed; returns the body's bytes (a download). */
  async bytes(method: string, path: string): Promise<Uint8Array> {
    const response = await fetch(`${this.origin}${path}`, { method, headers: this.headers() })
    if (!response.ok) {
      throw new Error(`${this.email}: ${method} ${path} answered ${response.status}`)
    }
    return new Uint8Array(await response.arrayBuffer())
  }

  /** A multipart upload of one file in the part `file`. */
  async upload<T>(path: string, name: string, content: Uint8Array, type: string): Promise<T> {
    const form = new FormData()
    form.append("file", new File([content], name, { type }))
    const response = await fetch(`${this.origin}${path}`, {
      method: "POST",
      headers: this.headers(),
      body: form,
    })
    const text = await response.text()
    if (!response.ok)
      throw new Error(`${this.email}: POST ${path} answered ${response.status}: ${text}`)
    return JSON.parse(text) as T
  }

  /** Signs in with email and password; returns the status, so a refused sign-in can be checked. */
  async signIn(password: string): Promise<number> {
    const reply = await this.send("POST", "/api/auth/sign-in/email", {
      email: this.email,
      password,
    })
    return reply.status
  }
}
