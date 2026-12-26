/**
 * A signed-in person talking to the JSON API, as the web app does: the session cookie and the
 * `Origin` header the CSRF check wants. Shared by the fixture generator (against the released
 * version) and the upgrade assertions (against this build).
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
  ) {}

  private headers(extra: Record<string, string> = {}) {
    return { origin: this.origin, cookie: this.cookie, ...extra }
  }

  private keep(response: Response) {
    const cookies = response.headers.getSetCookie().map((value) => value.split(";")[0] ?? "")
    if (cookies.length === 0) return
    const jar = new Map(
      [...this.cookie.split("; "), ...cookies]
        .filter((pair) => pair.includes("="))
        .map((pair) => [pair.slice(0, pair.indexOf("=")), pair] as const),
    )
    this.cookie = [...jar.values()].join("; ")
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
