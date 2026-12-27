/**
 * A company's own Better Auth server as the sign-in provider, with or without better-auth-scjwt.
 *
 * Two ways in, each optional:
 * - mail and password in this app's form, forwarded to their `/sign-in/email`, and their second
 *   step (`/two-factor/verify-totp`, `/two-factor/verify-backup-code`) when they use two-factor;
 * - the session their own site already set, when both run under one parent domain: only the
 *   configured cookie is read from the browser and forwarded, and nothing of theirs is relayed to
 *   the browser.
 *
 * Their tokens are never verified here: their server is asked (`/get-session`, past its cookie
 * cache) every time, at sign-in and again in the background, so a session they end, a person they
 * ban or delete, is gone here too. Each request made for a browser carries that browser's user
 * agent, `Sec-CH-UA-Platform` and address (`X-Forwarded-For`): better-auth-scjwt binds its tokens to
 * those three signals, so its server sees the same browser whether the browser or this server
 * asks (see the admin guide for what each of its modes needs).
 */
import type { LocalizedText } from "@audit/component-sdk/manifest"
import type {
  AuthCheck,
  AuthFetchResponse,
  AuthIdentity,
  AuthProviderDefinition,
  AuthRequest,
  AuthSecondFactor,
  AuthSettings,
  AuthStep,
  ComponentAuth,
} from "@audit/component-sdk/server"

/** One text in the three languages of the app. */
const t = (en: string, es: string, pt: string) => ({ en, es, "pt-BR": pt })

/** Their sessions are asked about again this often. */
const REVALIDATE_SECONDS = 300

const DEFAULT_COOKIE = "__Secure-better-auth.session_token"

export interface Config {
  readonly baseUrl: string
  readonly basePath: string
  /** `baseUrl` + `basePath`: every endpoint hangs off it, and it is the issuer. */
  readonly api: string
  readonly sessionCookie: string
  readonly headerTokens: boolean
  readonly credentials: boolean
  readonly sharedSession: boolean
  readonly siteName: string
  readonly signInPage: string | null
  readonly resetUrl: string | null
  readonly mfaField: string | null
}

/** The browser a request is made for: what better-auth-scjwt binds a token to. */
interface Signals {
  readonly ua: string | null
  readonly platform: string | null
  readonly ip: string | null
}

/** Their session behind ours, sealed by the host: where it lives and how to present it. */
interface SessionRef {
  readonly api: string
  /** The cookie it is presented in; `null` for `Authorization: Bearer`. */
  readonly cookie: string | null
  readonly token: string
  readonly subject: string
  readonly signals: Signals
}

/** The cookies their second step needs, and where it goes. */
interface PendingStep {
  readonly api: string
  readonly cookies: string
}

interface TheirUser {
  readonly id: string
  readonly email?: string | null
  readonly emailVerified?: boolean
  readonly name?: string | null
  readonly banned?: boolean | null
}

interface TheirSession {
  readonly session: Readonly<Record<string, unknown>> & { readonly createdAt?: string }
  readonly user: TheirUser
}

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "")

/** An http(s) address without a user or password in it, which would be shown and stored. */
const httpUrl = (value: string) => {
  const url = URL.parse(value)
  return url !== null &&
    (url.protocol === "https:" || url.protocol === "http:") &&
    url.username === "" &&
    url.password === ""
    ? url
    : null
}

/** Settings as stored, checked: the normalised config, or what is wrong with them. */
export const readConfig = (
  settings: AuthSettings,
): Config | { readonly field: string; readonly message: string } => {
  const base = httpUrl(text(settings.baseUrl))
  if (base === null || base.pathname !== "/" || base.search !== "" || base.hash !== "") {
    return {
      field: "baseUrl",
      message: "The address of their server, such as https://auth.example.com, without a path",
    }
  }
  const rawPath = text(settings.basePath) || "/api/auth"
  if (!/^\/[A-Za-z0-9._~\-/]*$/.test(rawPath)) {
    return { field: "basePath", message: "A path such as /api/auth" }
  }
  const basePath = rawPath.replace(/\/+$/, "") || ""
  const sessionCookie = text(settings.sessionCookie) || DEFAULT_COOKIE
  if (!/^[A-Za-z0-9!#$%&'*+\-.^_`|~]+$/.test(sessionCookie)) {
    return { field: "sessionCookie", message: "Not a cookie name" }
  }
  const headerTokens = settings.headerTokens === true
  const credentials = settings.credentials !== false
  const sharedSession = settings.sharedSession === true
  if (!credentials && !sharedSession) {
    return {
      field: "credentials",
      message: "Offer at least one way in: the password form or their site's session",
    }
  }
  if (sharedSession && headerTokens) {
    return {
      field: "sharedSession",
      message:
        "With tokens in a header their site keeps no session cookie that this app could read",
    }
  }
  const optionalUrl = (field: string) => {
    const value = text(settings[field])
    if (value === "") return null
    const url = httpUrl(value)
    return url === null ? undefined : url.toString()
  }
  const signInPage = optionalUrl("signInPage")
  if (signInPage === undefined) return { field: "signInPage", message: "Not an address" }
  const resetUrl = optionalUrl("resetUrl")
  if (resetUrl === undefined) return { field: "resetUrl", message: "Not an address" }
  const mfaField = text(settings.mfaField)
  if (mfaField !== "" && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(mfaField)) {
    return { field: "mfaField", message: "The name of a field of their session, such as mfaAt" }
  }
  return {
    baseUrl: base.origin,
    basePath,
    api: `${base.origin}${basePath}`,
    sessionCookie,
    headerTokens,
    credentials,
    sharedSession,
    siteName: text(settings.siteName) || base.hostname,
    signInPage,
    resetUrl,
    mfaField: mfaField === "" ? null : mfaField,
  }
}

const configOf = (settings: AuthSettings): Config => {
  const config = readConfig(settings)
  if ("field" in config) throw new Error(`Settings are not valid: ${config.field}`)
  return config
}

const signalsOf = (request: AuthRequest): Signals => ({
  ua: request.userAgent,
  platform: request.platform,
  ip: request.ip,
})

/** The headers that make their server see the browser, not this server. */
const browserHeaders = (signals: Signals): Record<string, string> => ({
  ...(signals.ua === null ? {} : { "user-agent": signals.ua }),
  ...(signals.platform === null ? {} : { "sec-ch-ua-platform": signals.platform }),
  ...(signals.ip === null ? {} : { "x-forwarded-for": signals.ip }),
})

/** `name=value` of the cookies `wanted` keeps, from their `Set-Cookie` headers. */
const setCookies = (response: AuthFetchResponse, wanted: (name: string) => boolean) => {
  const kept: Array<readonly [string, string]> = []
  for (const header of response.headers.getSetCookie()) {
    const pair = header.split(";", 1)[0] ?? ""
    const index = pair.indexOf("=")
    if (index <= 0) continue
    const name = pair.slice(0, index).trim()
    const value = pair.slice(index + 1).trim()
    const cleared = value === "" || /;\s*max-age=(0|-\d+)/i.test(header)
    if (wanted(name) && !cleared) kept.push([name, value])
  }
  return kept
}

const json = (response: AuthFetchResponse): unknown => {
  try {
    return JSON.parse(response.body)
  } catch {
    return undefined
  }
}

const codeOf = (response: AuthFetchResponse) => {
  const body = json(response)
  return typeof body === "object" && body !== null && "code" in body ? String(body.code) : ""
}

/** Clock difference allowed between this server and theirs. */
const SKEW_MS = 60_000

/**
 * When a second factor was used, by the `mfaField` of their session: `true` (at the session's
 * start), or a time between the session's start and now. Anything else, `0`, `false` or a time
 * outside the session, says nothing.
 */
export const mfaAtOf = (value: unknown, sessionCreatedAt: unknown, now = Date.now()) => {
  const created = new Date(String(sessionCreatedAt))
  const start = Number.isNaN(created.getTime()) ? null : created.getTime()
  if (value === true) return new Date(start ?? now)
  if (start === null || (typeof value !== "string" && typeof value !== "number")) return null
  const at = new Date(value).getTime()
  return at >= start - SKEW_MS && at <= now + SKEW_MS ? new Date(at) : null
}

const isUser = (value: unknown): value is TheirUser =>
  typeof value === "object" && value !== null && "id" in value && typeof value.id === "string"

/**
 * Their codes (Better Auth 1.7, its two-factor and admin plugins) for a refused sign-in or
 * second step: wrong or unknown credentials, an address not verified, a banned person, a wrong,
 * used-up or expired code, a step that ended. A 400, 401 or 403 without one of them comes from
 * something else in their place, such as a proxy or a firewall, and is no wrong password.
 */
const REFUSAL_CODES: Readonly<Record<string, true>> = {
  INVALID_EMAIL_OR_PASSWORD: true,
  INVALID_EMAIL: true,
  EMAIL_NOT_VERIFIED: true,
  BANNED_USER: true,
  INVALID_CODE: true,
  INVALID_BACKUP_CODE: true,
  INVALID_TWO_FACTOR_COOKIE: true,
  OTP_HAS_EXPIRED: true,
  TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE: true,
  TOTP_NOT_ENABLED: true,
  BACKUP_CODES_NOT_ENABLED: true,
}

export const createProvider = (auth: ComponentAuth, appUrl: string): AuthProviderDefinition => {
  const origin = new URL(appUrl).origin

  /** Their answer, or a throw that says what went wrong (the server log only). */
  const ask = async (
    url: string,
    init: { method?: "GET" | "POST"; headers?: Record<string, string>; body?: unknown },
  ) =>
    auth.fetch(url, {
      method: init.method ?? "GET",
      headers: {
        accept: "application/json",
        ...(init.body === undefined ? {} : { "content-type": "application/json", origin }),
        ...init.headers,
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    })

  const credentialHeaders = (cookie: string | null, token: string) =>
    cookie === null ? { authorization: `Bearer ${token}` } : { cookie: `${cookie}=${token}` }

  /** Their session for a credential, past their cookie cache; `null` when it no longer holds. */
  const session = async (
    api: string,
    cookie: string | null,
    token: string,
    signals: Signals,
  ): Promise<TheirSession | null> => {
    const response = await ask(`${api}/get-session?disableCookieCache=true`, {
      headers: { ...credentialHeaders(cookie, token), ...browserHeaders(signals) },
    })
    // Only their explicit answers end a session: `null` for none, or their code for one deleted
    // while it was read. Anything else (a proxy's 403, a maintenance page) is unavailable.
    if (response.status === 401 && codeOf(response) === "FAILED_TO_GET_SESSION") return null
    if (response.status !== 200) throw new Error(`get-session answered ${response.status}`)
    const body = json(response)
    if (body === null) return null
    if (
      typeof body !== "object" ||
      !("user" in body) ||
      !isUser(body.user) ||
      !("session" in body) ||
      typeof body.session !== "object" ||
      body.session === null
    ) {
      throw new Error("get-session answered with something that is not a session")
    }
    return body.user.banned === true ? null : (body as TheirSession)
  }

  const identity = (
    config: Config,
    user: TheirUser,
    mfaAt: Date | null,
    ref: SessionRef,
  ): AuthIdentity => ({
    issuer: config.api,
    subject: user.id,
    email: typeof user.email === "string" ? user.email : null,
    emailVerified: user.emailVerified === true,
    name: typeof user.name === "string" && user.name !== "" ? user.name : null,
    mfaAt,
    sessionRef: JSON.stringify(ref),
  })

  /** The session credential of a successful answer: their cookie, or the scjwt header token. */
  const credentialOf = (config: Config, response: AuthFetchResponse) => {
    if (config.headerTokens) {
      const token = response.headers.get("set-auth-token")
      if (token === null || token === "") {
        throw new Error("Their answer carried no set-auth-token header (are tokens in a header?)")
      }
      return { cookie: null, token }
    }
    const [found] = setCookies(response, (name) => name === config.sessionCookie)
    if (found === undefined) {
      throw new Error(`Their answer set no cookie named ${config.sessionCookie}`)
    }
    return { cookie: config.sessionCookie, token: found[1] }
  }

  /** A sign-in or second step's answer as a step. */
  const outcome = async (
    config: Config,
    response: AuthFetchResponse,
    signals: Signals,
    secondFactorPassed: boolean,
  ): Promise<AuthStep> => {
    if (response.status === 429) {
      const after = Number(
        response.headers.get("x-retry-after") ?? response.headers.get("retry-after"),
      )
      return {
        kind: "limited",
        retryAfterSeconds: Number.isFinite(after) && after > 0 ? after : 60,
      }
    }
    if (response.status === 403 && /ORIGIN/.test(codeOf(response))) {
      throw new Error(`Their server does not trust ${origin}: add it to trustedOrigins`)
    }
    if (
      (response.status === 400 || response.status === 401 || response.status === 403) &&
      REFUSAL_CODES[codeOf(response)] === true
    ) {
      return { kind: "invalid" }
    }
    if (response.status !== 200) throw new Error(`Their server answered ${response.status}`)
    const body = json(response)
    if (typeof body !== "object" || body === null) throw new Error("Their answer is not JSON")
    if ("twoFactorRedirect" in body && body.twoFactorRedirect === true) {
      const offered =
        "twoFactorMethods" in body && Array.isArray(body.twoFactorMethods)
          ? (body.twoFactorMethods as ReadonlyArray<unknown>)
          : ["totp"]
      const cookies = setCookies(
        response,
        (name) => name.endsWith(".two_factor") || name.endsWith(".dont_remember"),
      )
      if (cookies.length === 0) throw new Error("Their second step came without its cookie")
      const pending: PendingStep = {
        api: config.api,
        cookies: cookies.map(([name, value]) => `${name}=${value}`).join("; "),
      }
      return {
        kind: "second_factor",
        // Backup codes work wherever their two-factor does; codes by mail are not offered here.
        methods: offered.includes("totp") ? ["totp", "backup_code"] : ["backup_code"],
        state: JSON.stringify(pending),
      }
    }
    if (!("user" in body) || !isUser(body.user)) throw new Error("Their answer named nobody")
    const { cookie, token } = credentialOf(config, response)
    return {
      kind: "proven",
      identity: identity(config, body.user, secondFactorPassed ? new Date() : null, {
        api: config.api,
        cookie,
        token,
        subject: body.user.id,
        signals,
      }),
    }
  }

  /** A code for the second step `state` (from `outcome`) opened, as a step. */
  const verifyCode = async (
    config: Config,
    state: string,
    method: AuthSecondFactor,
    code: string,
    signals: Signals,
  ): Promise<AuthStep> => {
    const pending = JSON.parse(state) as PendingStep
    // A step begun under other settings is not finished under these.
    if (pending.api !== config.api) return { kind: "invalid" }
    const path = method === "totp" ? "verify-totp" : "verify-backup-code"
    const response = await ask(`${config.api}/two-factor/${path}`, {
      method: "POST",
      headers: { cookie: pending.cookies, ...browserHeaders(signals) },
      body: { code },
    })
    return outcome(config, response, signals, true)
  }

  const signOut = async (ref: SessionRef) => {
    await ask(`${ref.api}/sign-out`, {
      method: "POST",
      headers: { ...credentialHeaders(ref.cookie, ref.token), ...browserHeaders(ref.signals) },
      body: {},
    })
  }

  const field = (
    name: string,
    kind: "text" | "url" | "boolean",
    label: LocalizedText,
    help: LocalizedText,
    required = false,
  ) => ({ name, kind, label, help, required })

  /** What a failed request means for the owner, in their words. */
  const unreachable = (url: string, error: unknown) => {
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? String(error.code)
        : "network"
    const why: Record<string, LocalizedText> = {
      unresolved: t(
        `The name in ${url} does not resolve.`,
        `El nombre de ${url} no se resuelve.`,
        `O nome em ${url} não resolve.`,
      ),
      private: t(
        `${url} is a private address: set AUTH_ALLOW_PRIVATE_URLS=true on this server to allow it.`,
        `${url} es una dirección privada: define AUTH_ALLOW_PRIVATE_URLS=true en este servidor para permitirla.`,
        `${url} é um endereço privado: defina AUTH_ALLOW_PRIVATE_URLS=true neste servidor para permiti-lo.`,
      ),
      link_local: t(
        `${url} is a link-local address, which is never allowed.`,
        `${url} es una dirección de enlace local, que nunca se permite.`,
        `${url} é um endereço link-local, que nunca é permitido.`,
      ),
      plain_http: t(
        `${url} uses plain http on a public address: use https.`,
        `${url} usa http sin cifrar en una dirección pública: usa https.`,
        `${url} usa http sem criptografia em um endereço público: use https.`,
      ),
      redirect: t(
        `${url} answered with a redirect, which is not followed: check the base URL and path.`,
        `${url} respondió con una redirección, que no se sigue: revisa la URL base y la ruta.`,
        `${url} respondeu com um redirecionamento, que não é seguido: confira a URL base e o caminho.`,
      ),
      timeout: t(
        `${url} did not answer within 10 seconds.`,
        `${url} no respondió en 10 segundos.`,
        `${url} não respondeu em 10 segundos.`,
      ),
    }
    return (
      why[code] ??
      t(
        `${url} could not be reached (${code}).`,
        `No se pudo conectar con ${url} (${code}).`,
        `Não foi possível conectar a ${url} (${code}).`,
      )
    )
  }

  return {
    label: t("Your Better Auth server", "Tu servidor Better Auth", "Seu servidor Better Auth"),
    fields: [
      field(
        "baseUrl",
        "url",
        t("Address of their server", "Dirección de su servidor", "Endereço do servidor"),
        t(
          "The origin their Better Auth runs at (its baseURL), such as https://auth.example.com. Changing it later is a switch: everyone links again.",
          "El origen donde corre su Better Auth (su baseURL), como https://auth.example.com. Cambiarlo después es un cambio de proveedor: todos se vinculan de nuevo.",
          "A origem onde o Better Auth roda (o baseURL), como https://auth.example.com. Mudá-la depois é uma troca de provedor: todos se vinculam de novo.",
        ),
        true,
      ),
      field(
        "basePath",
        "text",
        t("Base path", "Ruta base", "Caminho base"),
        t(
          "Better Auth's basePath; /api/auth unless they changed it.",
          "El basePath de Better Auth; /api/auth salvo que lo hayan cambiado.",
          "O basePath do Better Auth; /api/auth, a menos que tenham mudado.",
        ),
      ),
      field(
        "sessionCookie",
        "text",
        t("Session cookie", "Cookie de sesión", "Cookie de sessão"),
        t(
          "The name of their session cookie: __Secure-better-auth.session_token over HTTPS, better-auth.session_token over plain HTTP, or with their cookiePrefix instead of better-auth. Only this cookie is ever read or sent.",
          "El nombre de su cookie de sesión: __Secure-better-auth.session_token con HTTPS, better-auth.session_token con HTTP, o con su cookiePrefix en lugar de better-auth. Solo esta cookie se lee o se envía.",
          "O nome do cookie de sessão: __Secure-better-auth.session_token com HTTPS, better-auth.session_token com HTTP, ou com o cookiePrefix deles no lugar de better-auth. Só este cookie é lido ou enviado.",
        ),
      ),
      field(
        "headerTokens",
        "boolean",
        t("Tokens in a header", "Tokens en una cabecera", "Tokens em um cabeçalho"),
        t(
          'On when their server runs better-auth-scjwt with tokenPlacement: "header" (set-auth-token and Authorization: Bearer).',
          'Actívalo si su servidor usa better-auth-scjwt con tokenPlacement: "header" (set-auth-token y Authorization: Bearer).',
          'Ative se o servidor usa better-auth-scjwt com tokenPlacement: "header" (set-auth-token e Authorization: Bearer).',
        ),
      ),
      field(
        "credentials",
        "boolean",
        t("Mail and password here", "Correo y contraseña aquí", "E-mail e senha aqui"),
        t(
          "People type their mail and password into this app's form; it is passed to their /sign-in/email. On unless you turn it off.",
          "Las personas escriben su correo y contraseña en el formulario de esta app; se pasan a su /sign-in/email. Activado salvo que lo desactives.",
          "As pessoas digitam e-mail e senha no formulário deste app; eles vão para /sign-in/email. Ativado, a menos que você desative.",
        ),
      ),
      field(
        "sharedSession",
        "boolean",
        t("Their site's session", "La sesión de su sitio", "A sessão do site"),
        t(
          "Offer to continue with the session their own site already set. Works only when both run under one parent domain and their cookie is set for it (crossSubDomainCookies).",
          "Ofrece continuar con la sesión que su propio sitio ya abrió. Solo funciona si ambos están bajo un mismo dominio padre y su cookie se define para él (crossSubDomainCookies).",
          "Oferece continuar com a sessão que o próprio site já abriu. Só funciona com os dois sob um mesmo domínio pai e o cookie definido para ele (crossSubDomainCookies).",
        ),
      ),
      field(
        "siteName",
        "text",
        t("Name of their site", "Nombre de su sitio", "Nome do site"),
        t(
          'Shown on the button, as in "Continue with your Acme session".',
          'Se muestra en el botón, como en "Continuar con tu sesión de Acme".',
          'Aparece no botão, como em "Continuar com sua sessão da Acme".',
        ),
      ),
      field(
        "signInPage",
        "url",
        t("Their sign-in page", "Su página de inicio de sesión", "A página de login deles"),
        t(
          "Where people sign in at their site when they must confirm it is them; it gets callbackURL to come back. Add this app's address to their trustedOrigins.",
          "Donde las personas inician sesión en su sitio cuando deben confirmar que son ellas; recibe callbackURL para volver. Añade la dirección de esta app a sus trustedOrigins.",
          "Onde as pessoas entram no site quando precisam confirmar a identidade; recebe callbackURL para voltar. Adicione o endereço deste app aos trustedOrigins deles.",
        ),
      ),
      field(
        "resetUrl",
        "url",
        t(
          "Password reset page",
          "Página para restablecer la contraseña",
          "Página de redefinição de senha",
        ),
        t(
          'Where "Forgot password" leads: their own page.',
          'Adónde lleva "Olvidé mi contraseña": su propia página.',
          'Para onde "Esqueci a senha" leva: a página deles.',
        ),
      ),
      field(
        "mfaField",
        "text",
        t("Second factor field", "Campo del segundo factor", "Campo do segundo fator"),
        t(
          "For their site's session: the field of their session that holds when a second factor was used (a time, or true). Leave empty if they keep none.",
          "Para la sesión de su sitio: el campo de su sesión que indica cuándo se usó un segundo factor (una hora, o true). Déjalo vacío si no tienen ninguno.",
          "Para a sessão do site: o campo da sessão que indica quando um segundo fator foi usado (um horário, ou true). Deixe vazio se não houver.",
        ),
      ),
    ],
    configure: async (settings) => {
      const config = readConfig(settings)
      if ("field" in config) return { problem: config }
      return {
        settings: {
          baseUrl: config.baseUrl,
          basePath: config.basePath,
          sessionCookie: config.sessionCookie,
          headerTokens: config.headerTokens,
          credentials: config.credentials,
          sharedSession: config.sharedSession,
          siteName: config.siteName,
          signInPage: config.signInPage ?? "",
          resetUrl: config.resetUrl ?? "",
          mfaField: config.mfaField ?? "",
        },
        issuer: config.api,
      }
    },
    describe: (settings) => {
      const config = configOf(settings)
      return {
        methods: [
          ...(config.credentials
            ? [
                {
                  kind: "credentials" as const,
                  ...(config.resetUrl === null ? {} : { resetUrl: config.resetUrl }),
                },
              ]
            : []),
          ...(config.sharedSession
            ? [
                {
                  kind: "redirect" as const,
                  label: t(
                    `Continue with your ${config.siteName} session`,
                    `Continuar con tu sesión de ${config.siteName}`,
                    `Continuar com sua sessão da ${config.siteName}`,
                  ),
                },
              ]
            : []),
        ],
        secondFactor: config.credentials ? ["totp", "backup_code"] : [],
      }
    },
    reportsMfa: true,
    revalidateEverySeconds: REVALIDATE_SECONDS,

    signIn: async (credentials, settings, request) => {
      const config = configOf(settings)
      if (!config.credentials) return { kind: "invalid" }
      const signals = signalsOf(request)
      const response = await ask(`${config.api}/sign-in/email`, {
        method: "POST",
        headers: browserHeaders(signals),
        body: { email: credentials.email, password: credentials.password, rememberMe: true },
      })
      return outcome(config, response, signals, false)
    },

    secondFactor: async (input, settings, request) =>
      verifyCode(configOf(settings), input.state, input.method, input.code, signalsOf(request)),

    redirect: {
      // Their session cookie lives on the parent domain, where any sibling host can set one.
      confirmSignIn: true,
      authorizationUrl: async (start) => {
        const config = configOf(start.settings)
        const back = new URL(start.redirectUri)
        back.searchParams.set("state", start.state)
        // To confirm it is them, people sign in at their site again and come back.
        if (start.forceLogin && config.signInPage !== null) {
          const page = new URL(config.signInPage)
          page.searchParams.set("callbackURL", back.toString())
          return page.toString()
        }
        return back.toString()
      },
      callback: async (input) => {
        const config = configOf(input.settings)
        if (!config.sharedSession) return null
        const token = input.request.cookie(config.sessionCookie)
        if (token === undefined || token === "") return null
        const signals = signalsOf(input.request)
        const theirs = await session(config.api, config.sessionCookie, token, signals)
        if (theirs === null) return null
        if (input.authenticatedAfter !== null) {
          const created = new Date(String(theirs.session.createdAt))
          if (Number.isNaN(created.getTime()) || created < input.authenticatedAfter) return null
        }
        const mfaAt =
          config.mfaField === null
            ? null
            : mfaAtOf(theirs.session[config.mfaField], theirs.session.createdAt)
        return identity(config, theirs.user, mfaAt, {
          api: config.api,
          cookie: config.sessionCookie,
          token,
          subject: theirs.user.id,
          signals,
        })
      },
    },

    reauthenticate: async (person, proof, settings) => {
      const config = configOf(settings)
      if (!config.credentials) return "unavailable"
      if (proof.password === undefined) return "needs_password"
      const signals: Signals = { ua: null, platform: null, ip: null }
      const response = await ask(`${config.api}/sign-in/email`, {
        method: "POST",
        headers: browserHeaders(signals),
        body: { email: person.email, password: proof.password, rememberMe: false },
      })
      let step = await outcome(config, response, signals, false)
      // They are asked by address, which may be someone else's there: with their two-factor on,
      // only the finished step says whose password it was.
      if (step.kind === "second_factor") {
        if (proof.code === undefined) return "needs_code"
        step = await verifyCode(config, step.state, "totp", proof.code, signals)
      }
      if (step.kind !== "proven") return "wrong"
      if (step.identity.sessionRef !== null) {
        await signOut(JSON.parse(step.identity.sessionRef) as SessionRef).catch(() => undefined)
      }
      return step.identity.subject === person.subject ? "ok" : "wrong"
    },

    revalidate: async (sessionRef) => {
      const ref = JSON.parse(sessionRef) as SessionRef
      const theirs = await session(ref.api, ref.cookie, ref.token, ref.signals)
      return theirs !== null && theirs.user.id === ref.subject ? "valid" : "revoked"
    },

    endSession: async (sessionRef) => signOut(JSON.parse(sessionRef) as SessionRef),

    checkConnection: async (settings) => {
      const config = configOf(settings)
      const checks: Array<AuthCheck> = []
      const reach = t("Their server answers", "Su servidor responde", "O servidor responde")
      const ok = `${config.api}/ok`
      let answered: AuthFetchResponse
      try {
        answered = await ask(ok, {})
      } catch (error) {
        return [{ name: reach, ok: false, message: unreachable(ok, error) }]
      }
      if (answered.status !== 200) {
        return [
          {
            name: reach,
            ok: false,
            message: t(
              `${ok} answered ${answered.status}: check the address and the base path (Better Auth's basePath).`,
              `${ok} respondió ${answered.status}: revisa la dirección y la ruta base (basePath de Better Auth).`,
              `${ok} respondeu ${answered.status}: confira o endereço e o caminho base (basePath do Better Auth).`,
            ),
          },
        ]
      }
      checks.push({
        name: reach,
        ok: true,
        message: t(`${ok} answered.`, `${ok} respondió.`, `${ok} respondeu.`),
      })

      const sessions = t(
        "Sessions can be checked",
        "Las sesiones se pueden comprobar",
        "As sessões podem ser verificadas",
      )
      const asked = await ask(`${config.api}/get-session?disableCookieCache=true`, {})
      checks.push(
        asked.status === 200
          ? {
              name: sessions,
              ok: true,
              message: t(
                "get-session answers; every session is checked there, past its cookie cache.",
                "get-session responde; cada sesión se comprueba ahí, sin su caché de cookies.",
                "get-session responde; cada sessão é verificada lá, sem o cache de cookies.",
              ),
            }
          : {
              name: sessions,
              ok: false,
              message: t(
                `get-session answered ${asked.status}.`,
                `get-session respondió ${asked.status}.`,
                `get-session respondeu ${asked.status}.`,
              ),
            },
      )

      // Their second step and sign-out carry a cookie, so their origin check applies to them.
      const trusted = t(
        "This app is a trusted origin",
        "Esta app es un origen de confianza",
        "Este app é uma origem confiável",
      )
      const probe = await ask(`${config.api}/sign-out`, {
        method: "POST",
        headers: { cookie: `${config.sessionCookie}=connection-test` },
        body: {},
      })
      const refused = probe.status === 403 && /ORIGIN/.test(codeOf(probe))
      checks.push({
        name: trusted,
        ok: !refused,
        message: refused
          ? t(
              `Their server refuses requests from ${origin}: add it to trustedOrigins in their Better Auth configuration.`,
              `Su servidor rechaza las peticiones de ${origin}: añádelo a trustedOrigins en su configuración de Better Auth.`,
              `O servidor recusa pedidos de ${origin}: adicione-o a trustedOrigins na configuração do Better Auth.`,
            )
          : t(
              `${origin} is among their trustedOrigins.`,
              `${origin} está entre sus trustedOrigins.`,
              `${origin} está entre os trustedOrigins deles.`,
            ),
      })
      return checks
    },
  }
}
