/**
 * A sign-in provider for tests, registered through `startServer(config, { authProviders })`.
 * Everything it does is in `control`: who exists there (and what it says about them), whether it
 * is down or slow, what it answers about its sessions, and how its redirect sign-in behaves. Each
 * capability can be left out, to stand in for a provider without reauthentication, without MFA
 * reporting, without redirects and so on.
 */
import type { AuthProvider, ProvenIdentity, SignInStep } from "@audit/application/auth/provider"
import { AuthUnavailable, ValidationError } from "@audit/domain/errors"
import { createHash, randomUUID } from "node:crypto"
import { Effect } from "effect"

export interface FakeAccount {
  readonly subject: string
  /** What the provider says the address is; change it to model an address changed there. */
  email: string | null
  emailVerified: boolean
  name: string | null
  password: string
  /** A second step: the code it accepts. */
  totp?: string
  /** For `reportsMfa`: the provider says this sign-in used a second factor. */
  mfa?: boolean
}

export interface FakeControl {
  /** Keyed by lowercased address. */
  readonly accounts: Map<string, FakeAccount>
  /** Every call fails with `AuthUnavailable`. */
  down: boolean
  /** Every call waits this long first. */
  delayMs: number
  /** Called (and awaited) at the start of every call: a test can hold a call mid-flight. */
  gate: () => Promise<void>
  /** The provider's own sessions, by reference. */
  readonly sessions: Map<string, "valid" | "revoked">
  revalidations: number
  /** The issuer of the last first step, for the second step that follows it. */
  issuer: string | null
  /** The redirect's callback answers this provider error instead of a code. */
  redirectError: string | null
  /** Issued redirect codes, single use. */
  readonly codes: Map<
    string,
    {
      readonly email: string
      readonly nonce: string
      readonly challenge: string
      readonly at: Date
    }
  >
}

export interface FakeOptions {
  readonly id?: string
  readonly credentials?: boolean
  readonly redirect?: boolean
  readonly reauthenticate?: boolean
  readonly reportsMfa?: boolean
  /** Sessions are asked about again this often (and `revalidate` exists). */
  readonly revalidateEverySeconds?: number
}

export interface FakeProvider {
  readonly provider: AuthProvider
  readonly control: FakeControl
  readonly add: (
    account: Omit<FakeAccount, "emailVerified" | "name"> & Partial<FakeAccount>,
  ) => FakeAccount
  /**
   * What the provider's sign-in page does: signs `email` in and answers the callback query for
   * the authorization URL core built, or null when the address is unknown there.
   */
  readonly authorize: (authorizationUrl: string, email: string) => URLSearchParams | null
}

const sha256url = (value: string) => createHash("sha256").update(value).digest("base64url")

export const makeFakeProvider = (options: FakeOptions = {}): FakeProvider => {
  const control: FakeControl = {
    accounts: new Map(),
    down: false,
    delayMs: 0,
    gate: async () => {},
    sessions: new Map(),
    revalidations: 0,
    issuer: null,
    redirectError: null,
    codes: new Map(),
  }

  const call = <A>(work: () => A) =>
    Effect.tryPromise({
      try: async () => {
        await control.gate()
        if (control.delayMs > 0) await Bun.sleep(control.delayMs)
        if (control.down) throw new Error("down")
        return work()
      },
      catch: () => new AuthUnavailable({ message: "The fake provider is down" }),
    })

  const identityOf = (account: FakeAccount, issuer: string, mfa: boolean): ProvenIdentity => {
    const ref = randomUUID()
    control.sessions.set(ref, "valid")
    return {
      issuer,
      subject: account.subject,
      email: account.email,
      emailVerified: account.emailVerified,
      name: account.name,
      mfaAt: mfa ? new Date() : null,
      sessionRef: ref,
    }
  }

  const issuerOf = (settings: Readonly<Record<string, unknown>>) => String(settings["issuer"])
  const reportsMfa = options.reportsMfa ?? true

  const provider: AuthProvider = {
    id: options.id ?? "fake",
    label: "Fake",
    fields: [{ name: "issuer", kind: "url", label: "Issuer", required: true }],
    configure: (settings) => {
      const issuer = settings["issuer"]
      return typeof issuer === "string" && issuer.startsWith("https://")
        ? Effect.succeed({ settings: { issuer }, issuer })
        : Effect.fail(
            new ValidationError({ message: "An https issuer is needed", field: "issuer" }),
          )
    },
    describe: () => ({
      methods: [
        ...(options.credentials === false
          ? []
          : [
              {
                _tag: "Credentials" as const,
                fields: [
                  { name: "email", kind: "email" as const, autocomplete: "username" },
                  { name: "password", kind: "password" as const, autocomplete: "current-password" },
                ],
                passwordReset: false,
              },
            ]),
        ...(options.redirect === true ? [{ _tag: "Redirect" as const, label: "Fake" }] : []),
      ],
      secondFactor: ["totp"],
    }),
    reportsMfa,
    ...(options.revalidateEverySeconds === undefined
      ? {}
      : {
          revalidateEverySeconds: options.revalidateEverySeconds,
          revalidate: (ref: string) =>
            call(() => {
              control.revalidations++
              return control.sessions.get(ref) === "valid"
                ? ("valid" as const)
                : ("revoked" as const)
            }),
        }),
    ...(options.credentials === false
      ? {}
      : {
          signInCredentials: (input, settings) =>
            call((): SignInStep => {
              control.issuer = issuerOf(settings)
              const account = control.accounts.get(input.email.toLowerCase())
              if (account === undefined || account.password !== input.password) {
                return { _tag: "Invalid" }
              }
              if (account.totp !== undefined) {
                return {
                  _tag: "SecondFactor",
                  methods: ["totp"],
                  setCookies: [`fake_challenge=${account.subject}; Path=/; HttpOnly`],
                }
              }
              return {
                _tag: "Proven",
                identity: identityOf(
                  account,
                  issuerOf(settings),
                  reportsMfa && account.mfa === true,
                ),
                setCookies: [],
              }
            }),
          secondFactor: (input, request) =>
            call((): SignInStep => {
              const subject = /fake_challenge=([^;]+)/.exec(
                request.headers.get("cookie") ?? "",
              )?.[1]
              const account = [...control.accounts.values()].find((a) => a.subject === subject)
              if (account?.totp === undefined || account.totp !== input.code)
                return { _tag: "Invalid" }
              return {
                _tag: "Proven",
                identity: identityOf(account, String(control.issuer), reportsMfa),
                setCookies: [],
              }
            }),
        }),
    ...(options.redirect === true
      ? {
          redirect: {
            authorizationUrl: (start) =>
              call(() => {
                control.issuer = issuerOf(start.settings)
                const url = new URL("https://idp.fake.example/authorize")
                url.searchParams.set("state", start.state)
                url.searchParams.set("nonce", start.nonce)
                url.searchParams.set("code_challenge", start.codeChallenge)
                url.searchParams.set("redirect_uri", start.redirectUri)
                if (start.forceLogin) url.searchParams.set("prompt", "login")
                return url.toString()
              }),
            callback: (input) =>
              call(() => {
                if (input.query.get("error") !== null) return null
                const code = input.query.get("code") ?? ""
                const issued = control.codes.get(code)
                control.codes.delete(code)
                if (
                  issued === undefined ||
                  issued.nonce !== input.nonce ||
                  issued.challenge !== sha256url(input.codeVerifier) ||
                  (input.authenticatedAfter !== null && issued.at < input.authenticatedAfter)
                ) {
                  return null
                }
                const account = control.accounts.get(issued.email)
                return account === undefined
                  ? null
                  : identityOf(
                      account,
                      issuerOf(input.settings),
                      reportsMfa && account.mfa === true,
                    )
              }),
          },
        }
      : {}),
    ...(options.reauthenticate === true
      ? {
          reauthenticate: (subject, proof) =>
            call(() => {
              const account = [...control.accounts.values()].find((a) => a.subject === subject)
              if (account === undefined) return "unavailable" as const
              if (proof.password === undefined) return "needs_password" as const
              return proof.password === account.password ? ("ok" as const) : ("wrong" as const)
            }),
        }
      : {}),
    endSession: (ref) =>
      call(() => {
        control.sessions.set(ref, "revoked")
      }),
    listSubjects: () =>
      call(() =>
        [...control.accounts.values()].map((account) => ({
          subject: account.subject,
          email: account.email,
          emailVerified: account.emailVerified,
        })),
      ),
  }

  return {
    provider,
    control,
    add: (account) => {
      const full: FakeAccount = { emailVerified: true, name: null, ...account }
      control.accounts.set((full.email ?? full.subject).toLowerCase(), full)
      return full
    },
    authorize: (authorizationUrl, email) => {
      const url = new URL(authorizationUrl)
      if (control.redirectError !== null) {
        return new URLSearchParams({
          state: url.searchParams.get("state") ?? "",
          error: control.redirectError,
        })
      }
      if (!control.accounts.has(email.toLowerCase())) return null
      const code = randomUUID()
      control.codes.set(code, {
        email: email.toLowerCase(),
        nonce: url.searchParams.get("nonce") ?? "",
        challenge: url.searchParams.get("code_challenge") ?? "",
        at: new Date(),
      })
      return new URLSearchParams({ state: url.searchParams.get("state") ?? "", code })
    },
  }
}
