/**
 * A sign-in provider component for the tests of provider components. Its people are a setting
 * (`subject address password [code]` per line); its `key` setting is a secret that must be
 * `open sesame`, or every call fails as if the provider were down. `GATEKEEPER_FAIL=1` makes it
 * fail to start. Its SDK import is type-only.
 */
import type { AuthIdentity, AuthSettings, ComponentServer } from "@audit/component-sdk/server"

const LABEL = "Gatekeeper"
const KEY = "open sesame"

interface Account {
  readonly subject: string
  readonly email: string
  readonly password: string
  readonly code: string | undefined
}

const accounts = (settings: AuthSettings): ReadonlyArray<Account> =>
  ((settings.accounts as ReadonlyArray<string> | undefined) ?? []).map((line) => {
    const [subject = "", email = "", password = "", code] = line.trim().split(/\s+/)
    return { subject, email, password, code }
  })

const identity = (settings: AuthSettings, account: Account, mfa: boolean): AuthIdentity => ({
  issuer: String(settings.issuer),
  subject: account.subject,
  email: account.email,
  emailVerified: true,
  name: null,
  mfaAt: mfa ? new Date() : null,
  sessionRef: `gate-session-${account.subject}`,
})

const unlocked = (settings: AuthSettings) => {
  if (settings.key !== KEY) throw new Error("The gate stays shut")
}

const server: ComponentServer = {
  register: (host) => {
    host.auth.provider({
      label: { en: LABEL, es: "Portero", "pt-BR": "Porteiro" },
      fields: [
        {
          name: "issuer",
          kind: "url",
          label: "Issuer",
          help: {
            en: "Where the gate stands.",
            es: "Dónde está la puerta.",
            "pt-BR": "Onde fica o portão.",
          },
          required: true,
        },
        {
          name: "accounts",
          kind: "list",
          label: "People",
          help: "subject address password [code]",
        },
        { name: "key", kind: "secret", label: "Key", help: "What opens the gate.", required: true },
      ],
      configure: async (settings) =>
        typeof settings.issuer === "string" && settings.issuer.startsWith("https://")
          ? {
              settings: {
                issuer: settings.issuer,
                accounts: settings.accounts ?? [],
                key: settings.key ?? "",
              },
              issuer: settings.issuer,
            }
          : { problem: { field: "issuer", message: "An https issuer is needed" } },
      describe: () => ({ methods: [{ kind: "credentials" }], secondFactor: ["totp"] }),
      reportsMfa: true,
      signIn: async (credentials, settings) => {
        unlocked(settings)
        const account = accounts(settings).find(
          (candidate) =>
            candidate.email === credentials.email.toLowerCase() &&
            candidate.password === credentials.password,
        )
        if (account === undefined) return { kind: "invalid" }
        if (account.code !== undefined) {
          return { kind: "second_factor", methods: ["totp"], state: account.subject }
        }
        return { kind: "proven", identity: identity(settings, account, false) }
      },
      secondFactor: async (input, settings) => {
        unlocked(settings)
        const account = accounts(settings).find((candidate) => candidate.subject === input.state)
        return account?.code === input.code
          ? { kind: "proven", identity: identity(settings, account, true) }
          : { kind: "invalid" }
      },
      reauthenticate: async (person, proof, settings) => {
        unlocked(settings)
        const account = accounts(settings).find((candidate) => candidate.subject === person.subject)
        if (account === undefined) return "unavailable"
        if (proof.password === undefined) return "needs_password"
        return proof.password === account.password ? "ok" : "wrong"
      },
      checkConnection: async (settings) => [
        {
          name: "Key",
          ok: settings.key === KEY,
          message:
            settings.key === KEY ? "The key opens the gate" : "The key does not open the gate",
        },
      ],
    })
  },
  activate: async () => {
    if (process.env.GATEKEEPER_FAIL === "1") throw new Error("The gatekeeper did not come to work")
  },
}

export default server
