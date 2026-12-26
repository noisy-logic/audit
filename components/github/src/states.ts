/**
 * The `state` of GitHub's browser flows (registering an app, installing it, connecting an
 * account). It is random, stored only as a hash, used once, valid for minutes, and bound both to
 * the person who started the flow and to a cookie of their browser: a link someone else started,
 * or one replayed in another browser, is refused.
 */
import type { ServerHost } from "@audit/component-sdk/server"
import { createHash, randomBytes } from "node:crypto"

export type Purpose = "manifest" | "install" | "connect"

export interface State {
  readonly purpose: Purpose
  readonly host: string
  readonly app: string | null
  readonly owner: string | null
  readonly public: boolean
  /** The PKCE verifier of a connect or install flow. */
  readonly verifier: string | null
}

/** Scoped to the component's routes, so no other page of the app ever receives it. */
export const COOKIE = "audit_github_flow"
const COOKIE_PATH = "/api/components/github"

const hash = (value: string) => createHash("sha256").update(value).digest("base64url")

const random = () => randomBytes(32).toString("base64url")

/** The verifier's S256 challenge (RFC 7636). */
export const challengeOf = (verifier: string) =>
  createHash("sha256").update(verifier).digest("base64url")

const cookieValue = (request: Request): string | null => {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [name, ...value] = part.trim().split("=")
    if (name === COOKIE) return value.join("=")
  }
  return null
}

export class States {
  constructor(
    private readonly host: ServerHost,
    private readonly lifetimeMs: number,
    private readonly now: () => number,
  ) {}

  /**
   * A new state for `userId`, and the `Set-Cookie` header that binds it to their browser. The
   * browser keeps one cookie for all its flows, so a second flow does not break the first.
   */
  async create(
    request: Request,
    userId: string,
    state: Omit<State, "verifier"> & {
      readonly pkce?: boolean
      /** The manifest flow: the GitHub page the form posts to, and the manifest. */
      readonly form?: { readonly target: string; readonly manifest: string }
    },
  ): Promise<{
    readonly state: string
    readonly cookie: string | null
    readonly verifier: string | null
  }> {
    const existing = cookieValue(request)
    const browser = existing !== null && /^[A-Za-z0-9_-]{43}$/.test(existing) ? existing : random()
    const value = random()
    const verifier = state.pkce === true ? random() : null
    await this.host.db.query("delete from states where expires_at < now()")
    await this.host.db.query(
      `insert into states (hash, user_id, browser, purpose, host, app, owner, public, verifier, expires_at, target, manifest)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        hash(value),
        userId,
        hash(browser),
        state.purpose,
        state.host,
        state.app,
        state.owner,
        state.public,
        verifier,
        new Date(this.now() + this.lifetimeMs),
        state.form?.target ?? null,
        state.form?.manifest ?? null,
      ],
    )
    const secure = new URL(this.host.url).protocol === "https:" ? "; Secure" : ""
    return {
      state: value,
      verifier,
      cookie:
        existing === browser
          ? null
          : `${COOKIE}=${browser}; Path=${COOKIE_PATH}; HttpOnly; SameSite=Lax; Max-Age=86400${secure}`,
    }
  }

  /**
   * The form of a manifest flow, without using the state up: for the person and browser that
   * started it, before it expires.
   */
  async form(
    request: Request,
    value: string | null,
    userId: string,
  ): Promise<{ readonly target: string; readonly manifest: string } | null> {
    const browser = cookieValue(request)
    if (value === null || value.length > 100 || browser === null) return null
    const [row] = await this.host.db.query<{ target: string | null; manifest: string | null }>(
      `select target, manifest from states
       where hash = $1 and user_id = $2 and browser = $3 and purpose = 'manifest' and expires_at > $4`,
      [hash(value), userId, hash(browser), new Date(this.now())],
    )
    return row?.target == null || row.manifest == null
      ? null
      : { target: row.target, manifest: row.manifest }
  }

  /**
   * Takes the state back once: it must exist, be unexpired, be for one of `purposes`, belong to
   * `userId` and come from the browser that started it. Anything else is `null`.
   */
  async consume(
    request: Request,
    value: string | null,
    userId: string,
    purposes: ReadonlyArray<Purpose>,
  ): Promise<State | null> {
    if (value === null || value.length > 100) return null
    const browser = cookieValue(request)
    const [row] = await this.host.db.query<{
      user_id: string
      browser: string
      purpose: Purpose
      host: string
      app: string | null
      owner: string | null
      public: boolean
      verifier: string | null
      expires_at: Date
    }>("delete from states where hash = $1 returning *", [hash(value)])
    if (
      row === undefined ||
      browser === null ||
      row.user_id !== userId ||
      row.browser !== hash(browser) ||
      !purposes.includes(row.purpose) ||
      row.expires_at.getTime() <= this.now()
    ) {
      return null
    }
    return {
      purpose: row.purpose,
      host: row.host,
      app: row.app,
      owner: row.owner,
      public: row.public,
      verifier: row.verifier,
    }
  }
}
