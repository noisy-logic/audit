/**
 * An OpenID Connect identity provider as the sign-in provider: authorization code flow with PKCE
 * (S256) and a nonce, the state core makes and checks, and an ID token checked here.
 *
 * - The issuer is exact: discovery must name the same string, and so must every token. A
 *   multi-tenant issuer (Entra ID's `common`, `organizations`, `consumers`, or `{tenantid}`) is
 *   refused, since its tokens name each person's own tenant and no exact check is possible.
 * - Only the asymmetric algorithms the owner lists are accepted; `none` and HMAC never are.
 * - Keys come from the issuer's JWKS through the host's pinned client, are kept 10 minutes at most
 *   (a withdrawn key stops counting), and are fetched again when a token's key is not among them
 *   or its signature does not check out with them (a rotation, with or without key ids). Sign-ins
 *   at the same time share one fetch; one that fails is unavailable, never a refusal.
 * - The address counts as verified only with `email_verified: true`, and for Google only where
 *   Google hosts it (Gmail, or a Workspace account's `hd`), which is also the domain an allow-list
 *   checks there.
 * - An allow-list by mail domain or group decides who may sign in at all.
 * - A second factor is read from `amr` or `acr`; confirming it is you asks with `prompt=login` and
 *   `max_age=0`, and the token's `auth_time` must be newer than the request.
 * - Signing out here can also end the session there, where the issuer offers an end-session page.
 */
import type { LocalizedText } from "@audit/component-sdk/manifest"
import type {
  AuthCheck,
  AuthFetchResponse,
  AuthIdentity,
  AuthProviderDefinition,
  AuthRedirectCallback,
  AuthSettings,
  ComponentAuth,
} from "@audit/component-sdk/server"
import {
  createLocalJWKSet,
  errors,
  type JSONWebKeySet,
  jwtVerify,
  type JWTPayload,
  type JWTVerifyGetKey,
} from "jose"

const t = (en: string, es: string, pt: string): LocalizedText => ({ en, es, "pt-BR": pt })

/** The asymmetric algorithms an owner may allow. */
export const ALGORITHMS = [
  "RS256",
  "RS384",
  "RS512",
  "PS256",
  "PS384",
  "PS512",
  "ES256",
  "ES384",
  "ES512",
  "EdDSA",
] as const
type Algorithm = (typeof ALGORITHMS)[number]
const DEFAULT_ALGORITHMS: ReadonlyArray<Algorithm> = ["RS256", "ES256"]
const KEY_TYPES: Record<string, string> = { RS: "RSA", PS: "RSA", ES: "EC", Ed: "OKP" }

/** Clock difference allowed between this server and the issuer. */
const SKEW_SECONDS = 60
const DISCOVERY_MS = 60 * 60_000
/** How long the issuer's keys are trusted without asking again: a withdrawn key stops at most. */
const KEYS_MS = 10 * 60_000

const MULTI_TENANT_SEGMENTS: Record<string, true> = {
  common: true,
  organizations: true,
  consumers: true,
}

interface Config {
  readonly issuer: string
  readonly clientId: string
  readonly clientSecret: string | null
  readonly algorithms: ReadonlyArray<Algorithm>
  readonly scopes: ReadonlyArray<string>
  readonly allowedDomains: ReadonlyArray<string>
  readonly allowedGroups: ReadonlyArray<string>
  readonly groupsClaim: string
  readonly mfaValues: ReadonlyArray<string>
  readonly buttonLabel: string
  readonly signOutThere: boolean
}

/** What the issuer's discovery document says, as far as it is used. */
interface Discovery {
  readonly issuer: string
  readonly authorizationEndpoint: string
  readonly tokenEndpoint: string
  readonly jwksUri: string
  readonly userinfoEndpoint: string | null
  readonly endSessionEndpoint: string | null
  readonly codeChallengeMethods: ReadonlyArray<string> | null
  readonly signingAlgorithms: ReadonlyArray<string> | null
  readonly tokenAuthMethods: ReadonlyArray<string> | null
  readonly issParameter: boolean
  /**
   * Whether the issuer answered from a private address. Only then may its endpoints be private:
   * a public issuer must not point this server at the network `AUTH_ALLOW_PRIVATE_URLS` opened.
   */
  readonly private: boolean
}

/** An issuer's JWKS as fetched, and when. */
interface KeySet {
  readonly at: number
  readonly keys: JSONWebKeySet
  readonly set: JWTVerifyGetKey
}

interface SessionRef {
  readonly issuer: string
  readonly idToken: string
}

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "")

const lines = (value: unknown) =>
  (Array.isArray(value) ? value : [])
    .filter((line): line is string => typeof line === "string")
    .map((line) => line.trim())
    .filter((line) => line !== "")

const strings = (value: unknown): ReadonlyArray<string> | null =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : null

const MULTI_TENANT_MESSAGE =
  "A multi-tenant issuer signs in people of any organization, and each token names their own tenant as issuer, so it cannot be checked exactly. Use your tenant's own issuer, such as https://login.microsoftonline.com/<tenant id>/v2.0"

/**
 * Why `issuer` names more than one organization, or null: a `{tenantid}` placeholder anywhere,
 * or Microsoft's `common`, `organizations` and `consumers` in place of a tenant.
 */
const multiTenant = (issuer: string) => {
  if (/\{|%7b/i.test(issuer)) return MULTI_TENANT_MESSAGE
  const url = URL.parse(issuer)
  if (
    url === null ||
    !/(^|\.)(microsoftonline\.[a-z.]+|login\.microsoft\.com|login\.windows\.net|sts\.windows\.net)$/.test(
      url.hostname,
    )
  ) {
    return null
  }
  const tenant = url.pathname.split("/")[1]?.toLowerCase() ?? ""
  return MULTI_TENANT_SEGMENTS[tenant] === true ? MULTI_TENANT_MESSAGE : null
}

export const readConfig = (
  settings: AuthSettings,
): Config | { readonly field: string; readonly message: string } => {
  const issuer = text(settings.issuer)
  const url = URL.parse(issuer)
  if (
    url === null ||
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== ""
  ) {
    return {
      field: "issuer",
      message:
        "The issuer exactly as the provider names it, such as https://id.example.com/realms/acme",
    }
  }
  const tenant = multiTenant(issuer)
  if (tenant !== null) return { field: "issuer", message: tenant }
  const clientId = text(settings.clientId)
  if (clientId === "") return { field: "clientId", message: "The client id the provider gave" }
  const listed = lines(settings.algorithms)
  const unknown = listed.find((name) => !(ALGORITHMS as ReadonlyArray<string>).includes(name))
  if (unknown !== undefined) {
    return {
      field: "algorithms",
      message: `${unknown} is not allowed; choose from ${ALGORITHMS.join(", ")}`,
    }
  }
  const domains = lines(settings.allowedDomains).map((domain) =>
    domain.replace(/^@/, "").toLowerCase(),
  )
  const badDomain = domains.find((domain) => !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain))
  if (badDomain !== undefined) {
    return { field: "allowedDomains", message: `"${badDomain}" is not a mail domain` }
  }
  const secret = text(settings.clientSecret)
  return {
    issuer,
    clientId,
    clientSecret: secret === "" ? null : secret,
    algorithms: listed.length === 0 ? DEFAULT_ALGORITHMS : (listed as Array<Algorithm>),
    scopes: [...new Set(["openid", ...lines(settings.scopes)])],
    allowedDomains: [...new Set(domains)],
    allowedGroups: lines(settings.allowedGroups),
    groupsClaim: text(settings.groupsClaim) || "groups",
    mfaValues: lines(settings.mfaValues).length === 0 ? ["mfa"] : lines(settings.mfaValues),
    buttonLabel: text(settings.buttonLabel),
    signOutThere: settings.signOutThere === true,
  }
}

const configOf = (settings: AuthSettings): Config => {
  const config = readConfig(settings)
  if ("field" in config) throw new Error(`Settings are not valid: ${config.field}`)
  return config
}

const parse = (response: AuthFetchResponse): unknown => {
  try {
    return JSON.parse(response.body)
  } catch {
    return undefined
  }
}

const field = (body: unknown, name: string): unknown =>
  typeof body === "object" && body !== null
    ? (body as Readonly<Record<string, unknown>>)[name]
    : undefined

/**
 * An endpoint of the discovery document: an address on https, or on http only when the issuer is
 * (which the host lets through only for private addresses).
 */
const endpoint = (issuer: string, body: unknown, name: string, required: boolean) => {
  const value = field(body, name)
  if (value === undefined && !required) return null
  const url = typeof value === "string" ? URL.parse(value) : null
  if (url === null || (url.protocol !== "https:" && url.protocol !== new URL(issuer).protocol)) {
    throw new Error(`The discovery document's ${name} is not an https address`)
  }
  return url.toString()
}

const groupsOf = (claims: Readonly<Record<string, unknown>>, claim: string) => {
  const value = claims[claim]
  if (typeof value === "string") return [value]
  return strings(value) ?? []
}

/** Google's issuer: it signs in any Google account, whatever its address. */
const GOOGLE = "https://accounts.google.com"

/**
 * The address of the claims, whether the issuer vouches for it, and the mail domain an allow-list
 * checks (empty when none counts). `hd` is the ID token's own.
 *
 * Google sets `email_verified` for any address it checked once, also an address at a company's
 * domain on a personal Google account, which may have changed hands since. It is authoritative
 * only for Gmail addresses and for Workspace accounts, which carry `hd`, the organization's domain
 * (https://developers.google.com/identity/gsi/web/guides/verify-google-id-token). So for Google
 * an address counts only with one of those, and the allow-list checks `hd`, not the address.
 */
export const addressOf = (
  issuer: string,
  claims: Readonly<Record<string, unknown>>,
  hd: unknown,
) => {
  const email = typeof claims.email === "string" && claims.email !== "" ? claims.email : null
  const verified =
    email !== null && (claims.email_verified === true || claims.email_verified === "true")
  const domain = verified ? (email.split("@").at(-1)?.toLowerCase() ?? "") : ""
  if (issuer !== GOOGLE) return { email, emailVerified: verified, domain }
  const workspace = typeof hd === "string" ? hd.trim().toLowerCase() : ""
  const vouched = verified && (workspace !== "" || domain === "gmail.com")
  return {
    email,
    emailVerified: vouched,
    domain: vouched ? workspace || domain : "",
  }
}

/** Whether the claims show a second factor: an `amr` value or the `acr` the owner listed. */
const usedSecondFactor = (claims: JWTPayload, values: ReadonlyArray<string>) => {
  const amr = strings(claims.amr) ?? []
  return amr.some((method) => values.includes(method)) || values.includes(text(claims.acr))
}

const settingField = (
  name: string,
  kind: "text" | "url" | "boolean" | "secret" | "list",
  label: LocalizedText,
  help: LocalizedText,
  required = false,
) => ({ name, kind, label, help, required })

const check = (name: LocalizedText, ok: boolean, message: LocalizedText): AuthCheck => ({
  name,
  ok,
  message,
})

export const createProvider = (auth: ComponentAuth): AuthProviderDefinition => {
  const discoveries = new Map<string, { readonly at: number; readonly discovery: Discovery }>()
  const keySets = new Map<string, KeySet>()
  /** The fetch of a JWKS under way, which every sign-in needing it waits for. */
  const fetching = new Map<string, Promise<KeySet>>()

  /** A JSON object from `url`; `publicOnly` for an endpoint a public issuer named. */
  const getJson = async (
    url: string,
    publicOnly: boolean,
    headers: Record<string, string> = {},
  ) => {
    const response = await auth.fetch(url, {
      headers: { accept: "application/json", ...headers },
      publicOnly,
    })
    if (response.status !== 200) throw new Error(`${url} answered ${response.status}`)
    const body = parse(response)
    if (typeof body !== "object" || body === null) throw new Error(`${url} answered no JSON object`)
    return { body, private: response.private }
  }

  /** The issuer's discovery document, kept an hour; its issuer must be exactly the configured one. */
  const discover = async (config: Config, fresh = false): Promise<Discovery> => {
    const cached = discoveries.get(config.issuer)
    if (!fresh && cached !== undefined && Date.now() - cached.at < DISCOVERY_MS) {
      return cached.discovery
    }
    const { body, private: privateIssuer } = await getJson(
      `${config.issuer.replace(/\/+$/, "")}/.well-known/openid-configuration`,
      false,
    )
    const named = field(body, "issuer")
    if (typeof named === "string" && multiTenant(named) !== null)
      throw new Error(MULTI_TENANT_MESSAGE)
    if (named !== config.issuer) {
      throw new Error(
        `The discovery document names the issuer ${String(named)}, not ${config.issuer}`,
      )
    }
    const discovery: Discovery = {
      issuer: named,
      authorizationEndpoint: endpoint(named, body, "authorization_endpoint", true)!,
      tokenEndpoint: endpoint(named, body, "token_endpoint", true)!,
      jwksUri: endpoint(named, body, "jwks_uri", true)!,
      userinfoEndpoint: endpoint(named, body, "userinfo_endpoint", false),
      endSessionEndpoint: endpoint(named, body, "end_session_endpoint", false),
      codeChallengeMethods: strings(field(body, "code_challenge_methods_supported")),
      signingAlgorithms: strings(field(body, "id_token_signing_alg_values_supported")),
      tokenAuthMethods: strings(field(body, "token_endpoint_auth_methods_supported")),
      issParameter: field(body, "authorization_response_iss_parameter_supported") === true,
      private: privateIssuer,
    }
    discoveries.set(config.issuer, { at: Date.now(), discovery })
    return discovery
  }

  /** The issuer's keys, fetched now; a fetch already under way is shared. */
  const fetchKeys = (discovery: Discovery): Promise<KeySet> => {
    const { jwksUri } = discovery
    const running = fetching.get(jwksUri)
    if (running !== undefined) return running
    const started = getJson(jwksUri, !discovery.private)
      .then(({ body }) => {
        if (!Array.isArray(field(body, "keys"))) throw new Error(`${jwksUri} lists no keys`)
        const keys = body as JSONWebKeySet
        const entry: KeySet = { at: Date.now(), keys, set: createLocalJWKSet(keys) }
        keySets.set(jwksUri, entry)
        return entry
      })
      .finally(() => fetching.delete(jwksUri))
    fetching.set(jwksUri, started)
    return started
  }

  /**
   * The ID token's claims when it checks out (signature with an allowed algorithm and a key of the
   * issuer, issuer, audience, times); null when it does not. A JWKS that cannot be had throws.
   */
  const verifyIdToken = async (idToken: string, config: Config, discovery: Discovery) => {
    const options = {
      issuer: config.issuer,
      audience: config.clientId,
      algorithms: [...config.algorithms],
      clockTolerance: SKEW_SECONDS,
      requiredClaims: ["sub", "iat", "exp"],
    }
    /** The claims, null for a token that does not check out, "stale" when newer keys might. */
    const verifyWith = async (keys: KeySet) => {
      try {
        return (await jwtVerify(idToken, keys.set, options)).payload
      } catch (error) {
        if (
          error instanceof errors.JWKSNoMatchingKey ||
          error instanceof errors.JWSSignatureVerificationFailed
        ) {
          return "stale" as const
        }
        if (error instanceof errors.JOSEError) return null
        throw error
      }
    }
    const kept = keySets.get(discovery.jwksUri)
    const keys =
      kept !== undefined && Date.now() - kept.at < KEYS_MS ? kept : await fetchKeys(discovery)
    const claims = await verifyWith(keys)
    if (claims !== "stale") return claims
    // Keys fetched for this very token have nothing newer to say.
    if (keys !== kept) return null
    // The issuer may have rotated its keys, with or without key ids. Tokens come only from its
    // token endpoint, so nobody else can make this fetch happen.
    const again = await verifyWith(await fetchKeys(discovery))
    return again === "stale" ? null : again
  }

  /** Exchanges the code. Null when the issuer refused it (used, expired, another verifier). */
  const exchange = async (config: Config, discovery: Discovery, input: AuthRedirectCallback) => {
    const form = new URLSearchParams({
      grant_type: "authorization_code",
      code: input.query.get("code") ?? "",
      redirect_uri: input.redirectUri,
      code_verifier: input.codeVerifier,
      client_id: config.clientId,
    })
    const headers: Record<string, string> = {
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
    }
    if (config.clientSecret !== null) {
      const methods = discovery.tokenAuthMethods ?? ["client_secret_basic"]
      if (methods.includes("client_secret_basic")) {
        const pair = `${encodeURIComponent(config.clientId)}:${encodeURIComponent(config.clientSecret)}`
        headers.authorization = `Basic ${Buffer.from(pair).toString("base64")}`
      } else {
        form.set("client_secret", config.clientSecret)
      }
    }
    const response = await auth.fetch(discovery.tokenEndpoint, {
      method: "POST",
      headers,
      body: form.toString(),
      publicOnly: !discovery.private,
    })
    const body = parse(response)
    const error = text(field(body, "error"))
    if (error === "invalid_client" || error === "unauthorized_client") {
      throw new Error(`The token endpoint refused the client (${error}): check its id and secret`)
    }
    if (response.status === 400 || response.status === 401) return null
    if (response.status !== 200) throw new Error(`The token endpoint answered ${response.status}`)
    const idToken = field(body, "id_token")
    if (typeof idToken !== "string") throw new Error("The token endpoint answered no id_token")
    const accessToken = field(body, "access_token")
    return { idToken, accessToken: typeof accessToken === "string" ? accessToken : null }
  }

  /** Claims the ID token left out, from the userinfo endpoint; the same subject only. */
  const userinfo = async (
    discovery: Discovery,
    accessToken: string | null,
    subject: string,
  ): Promise<Readonly<Record<string, unknown>>> => {
    if (discovery.userinfoEndpoint === null || accessToken === null) return {}
    const { body } = await getJson(discovery.userinfoEndpoint, !discovery.private, {
      authorization: `Bearer ${accessToken}`,
    })
    return field(body, "sub") === subject ? (body as Readonly<Record<string, unknown>>) : {}
  }

  const callback = async (input: AuthRedirectCallback): Promise<AuthIdentity | null> => {
    const config = configOf(input.settings)
    const { query } = input
    if (query.get("error") !== null || (query.get("code") ?? "") === "") return null
    const discovery = await discover(config)
    // RFC 9207: the answer names who sent it, so another issuer's code is never sent here.
    const iss = query.get("iss")
    if (iss === null ? discovery.issParameter : iss !== config.issuer) return null

    const tokens = await exchange(config, discovery, input)
    if (tokens === null) return null
    const claims = await verifyIdToken(tokens.idToken, config, discovery)
    if (claims === null || claims.nonce !== input.nonce) return null
    const subject = text(claims.sub)
    if (subject === "") return null
    // With several audiences the token must say it was issued to this client.
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
    if ((audiences.length > 1 || claims.azp !== undefined) && claims.azp !== config.clientId) {
      return null
    }
    const authTime = typeof claims.auth_time === "number" ? claims.auth_time : null
    // Confirming it is you needs a sign-in at or after the request, to the second, without the
    // token's clock tolerance: a sign-in from before it proves nothing new. The issuer's clock
    // must not lag this server's by more than the time the person takes there.
    if (
      input.authenticatedAfter !== null &&
      (authTime === null || authTime < Math.floor(input.authenticatedAfter.getTime() / 1000))
    ) {
      return null
    }

    const needsMore =
      typeof claims.email !== "string" ||
      (config.allowedGroups.length > 0 && claims[config.groupsClaim] === undefined)
    const extra = needsMore ? await userinfo(discovery, tokens.accessToken, subject) : {}
    const merged: Readonly<Record<string, unknown>> = { ...extra, ...claims }
    const { email, emailVerified, domain } = addressOf(config.issuer, merged, claims.hd)

    if (config.allowedDomains.length > 0 || config.allowedGroups.length > 0) {
      const groups = groupsOf(merged, config.groupsClaim)
      const allowed =
        config.allowedDomains.includes(domain) ||
        groups.some((group) => config.allowedGroups.includes(group))
      if (!allowed) return null
    }

    const name = text(merged.name) || text(merged.preferred_username) || null
    return {
      issuer: config.issuer,
      subject,
      email,
      emailVerified,
      name,
      mfaAt: usedSecondFactor(claims, config.mfaValues)
        ? new Date((authTime ?? Math.floor(Date.now() / 1000)) * 1000)
        : null,
      sessionRef:
        config.signOutThere && discovery.endSessionEndpoint !== null
          ? JSON.stringify({ issuer: config.issuer, idToken: tokens.idToken } satisfies SessionRef)
          : null,
    }
  }

  return {
    label: t("OpenID Connect", "OpenID Connect", "OpenID Connect"),
    fields: [
      settingField(
        "issuer",
        "url",
        t("Issuer", "Emisor", "Emissor"),
        t(
          "Exactly as the provider names it in its discovery document, such as https://id.example.com/realms/acme. Changing it later is a switch: everyone links again.",
          "Exactamente como el proveedor lo nombra en su documento de descubrimiento, como https://id.example.com/realms/acme. Cambiarlo después es un cambio de proveedor: todos se vinculan de nuevo.",
          "Exatamente como o provedor o nomeia no documento de descoberta, como https://id.example.com/realms/acme. Mudá-lo depois é uma troca de provedor: todos se vinculam de novo.",
        ),
        true,
      ),
      settingField(
        "clientId",
        "text",
        t("Client id", "Id de cliente", "Id do cliente"),
        t(
          "From the application you registered at the provider, with the redirect address these settings show for this issuer.",
          "De la aplicación que registraste en el proveedor, con la dirección de redirección que estos ajustes muestran para este emisor.",
          "Do aplicativo que você registrou no provedor, com o endereço de redirecionamento que estas configurações mostram para este emissor.",
        ),
        true,
      ),
      settingField(
        "clientSecret",
        "secret",
        t("Client secret", "Secreto de cliente", "Segredo do cliente"),
        t(
          "For a confidential client; leave empty for a public one (PKCE only). Stored encrypted and never shown again.",
          "Para un cliente confidencial; déjalo vacío para uno público (solo PKCE). Se guarda cifrado y no se vuelve a mostrar.",
          "Para um cliente confidencial; deixe vazio para um público (só PKCE). Guardado criptografado e nunca mais exibido.",
        ),
      ),
      settingField(
        "buttonLabel",
        "text",
        t("Button", "Botón", "Botão"),
        t(
          'What the sign-in button says, such as "Sign in with Acme".',
          'Lo que dice el botón de inicio de sesión, como "Iniciar sesión con Acme".',
          'O que o botão de entrar diz, como "Entrar com Acme".',
        ),
      ),
      settingField(
        "allowedDomains",
        "list",
        t("Allowed mail domains", "Dominios de correo permitidos", "Domínios de e-mail permitidos"),
        t(
          "One per line, such as example.com: only people whose verified address is in one may sign in. Empty with no groups either: everyone the provider signs in.",
          "Uno por línea, como example.com: solo pueden entrar quienes tengan una dirección verificada en uno. Vacío y sin grupos: todos los que el proveedor autentique.",
          "Um por linha, como example.com: só entra quem tem um endereço verificado em um deles. Vazio e sem grupos: todos que o provedor autenticar.",
        ),
      ),
      settingField(
        "allowedGroups",
        "list",
        t("Allowed groups", "Grupos permitidos", "Grupos permitidos"),
        t(
          "One per line: people in any of them may sign in too, as the groups claim names them.",
          "Uno por línea: quienes estén en alguno también pueden entrar, como los nombra el claim de grupos.",
          "Um por linha: quem estiver em algum também pode entrar, como o claim de grupos os nomeia.",
        ),
      ),
      settingField(
        "groupsClaim",
        "text",
        t("Groups claim", "Claim de grupos", "Claim de grupos"),
        t(
          "Where the token lists a person's groups; groups when empty.",
          "Dónde el token lista los grupos de la persona; groups si está vacío.",
          "Onde o token lista os grupos da pessoa; groups se vazio.",
        ),
      ),
      settingField(
        "mfaValues",
        "list",
        t("Second factor values", "Valores de segundo factor", "Valores de segundo fator"),
        t(
          "amr or acr values that mean a second factor was used, one per line; mfa when empty.",
          "Valores de amr o acr que indican que se usó un segundo factor, uno por línea; mfa si está vacío.",
          "Valores de amr ou acr que indicam que um segundo fator foi usado, um por linha; mfa se vazio.",
        ),
      ),
      settingField(
        "algorithms",
        "list",
        t("Signing algorithms", "Algoritmos de firma", "Algoritmos de assinatura"),
        t(
          `Those the ID token may be signed with, one per line, from ${ALGORITHMS.join(", ")}; RS256 and ES256 when empty.`,
          `Con los que puede firmarse el token de identidad, uno por línea, de ${ALGORITHMS.join(", ")}; RS256 y ES256 si está vacío.`,
          `Com os quais o token de identidade pode ser assinado, um por linha, de ${ALGORITHMS.join(", ")}; RS256 e ES256 se vazio.`,
        ),
      ),
      settingField(
        "scopes",
        "list",
        t("Extra scopes", "Scopes adicionales", "Escopos adicionais"),
        t(
          "Asked for besides openid, one per line, such as email and profile.",
          "Pedidos además de openid, uno por línea, como email y profile.",
          "Pedidos além de openid, um por linha, como email e profile.",
        ),
      ),
      settingField(
        "signOutThere",
        "boolean",
        t("Sign out there too", "Cerrar sesión allí también", "Sair lá também"),
        t(
          "Signing out here also ends the session at the provider, where it offers an end-session page. Register this app's /sign-in as an address to return to after signing out.",
          "Cerrar sesión aquí también termina la sesión en el proveedor, si ofrece una página de cierre. Registra /sign-in de esta app como dirección de vuelta tras cerrar sesión.",
          "Sair aqui também encerra a sessão no provedor, se ele oferece uma página de encerramento. Registre /sign-in deste app como endereço de volta após sair.",
        ),
      ),
    ],
    configure: async (settings) => {
      const config = readConfig(settings)
      if ("field" in config) return { problem: config }
      return {
        settings: {
          issuer: config.issuer,
          clientId: config.clientId,
          clientSecret: config.clientSecret ?? "",
          buttonLabel: config.buttonLabel,
          allowedDomains: config.allowedDomains,
          allowedGroups: config.allowedGroups,
          groupsClaim: config.groupsClaim,
          mfaValues: config.mfaValues,
          algorithms: config.algorithms,
          scopes: config.scopes.filter((scope) => scope !== "openid"),
          signOutThere: config.signOutThere,
        },
        issuer: config.issuer,
      }
    },
    describe: (settings) => {
      const config = configOf(settings)
      const label = config.buttonLabel
      return {
        methods: [
          {
            kind: "redirect",
            label:
              label === ""
                ? t(
                    "Sign in with your organization",
                    "Iniciar sesión con tu organización",
                    "Entrar com a sua organização",
                  )
                : t(label, label, label),
          },
        ],
        secondFactor: [],
      }
    },
    reportsMfa: true,

    redirect: {
      authorizationUrl: async (start) => {
        const config = configOf(start.settings)
        const discovery = await discover(config)
        if (
          discovery.codeChallengeMethods !== null &&
          !discovery.codeChallengeMethods.includes("S256")
        ) {
          throw new Error("The issuer does not offer PKCE with S256")
        }
        const url = new URL(discovery.authorizationEndpoint)
        url.searchParams.set("response_type", "code")
        url.searchParams.set("client_id", config.clientId)
        url.searchParams.set("redirect_uri", start.redirectUri)
        url.searchParams.set("scope", config.scopes.join(" "))
        url.searchParams.set("state", start.state)
        url.searchParams.set("nonce", start.nonce)
        url.searchParams.set("code_challenge", start.codeChallenge)
        url.searchParams.set("code_challenge_method", "S256")
        if (start.forceLogin) {
          url.searchParams.set("prompt", "login")
          url.searchParams.set("max_age", "0")
        }
        return url.toString()
      },
      callback,
    },

    signOutUrl: async (sessionRef, settings, returnTo) => {
      const config = configOf(settings)
      const ref = JSON.parse(sessionRef) as SessionRef
      if (!config.signOutThere || ref.issuer !== config.issuer) return null
      const discovery = await discover(config)
      if (discovery.endSessionEndpoint === null) return null
      const url = new URL(discovery.endSessionEndpoint)
      url.searchParams.set("id_token_hint", ref.idToken)
      url.searchParams.set("client_id", config.clientId)
      url.searchParams.set("post_logout_redirect_uri", returnTo)
      return url.toString()
    },

    checkConnection: async (settings) => {
      const config = configOf(settings)
      const found = t("The issuer answers", "El emisor responde", "O emissor responde")
      let discovery: Discovery
      try {
        discovery = await discover(config, true)
      } catch (error) {
        const code =
          typeof error === "object" && error !== null && "code" in error ? String(error.code) : null
        const reason = error instanceof Error ? error.message : String(error)
        return [
          check(
            found,
            false,
            code === "private"
              ? t(
                  `${config.issuer} is a private address: set AUTH_ALLOW_PRIVATE_URLS=true on this server to allow it.`,
                  `${config.issuer} es una dirección privada: define AUTH_ALLOW_PRIVATE_URLS=true en este servidor para permitirla.`,
                  `${config.issuer} é um endereço privado: defina AUTH_ALLOW_PRIVATE_URLS=true neste servidor para permiti-lo.`,
                )
              : t(
                  `Discovery at ${config.issuer} failed: ${reason}`,
                  `El descubrimiento en ${config.issuer} falló: ${reason}`,
                  `A descoberta em ${config.issuer} falhou: ${reason}`,
                ),
          ),
        ]
      }
      const checks: Array<AuthCheck> = [
        check(
          found,
          true,
          t(
            `Discovery names exactly ${config.issuer}.`,
            `El descubrimiento nombra exactamente ${config.issuer}.`,
            `A descoberta nomeia exatamente ${config.issuer}.`,
          ),
        ),
      ]

      const pkce = discovery.codeChallengeMethods
      checks.push(
        check(
          t("PKCE", "PKCE", "PKCE"),
          pkce === null || pkce.includes("S256"),
          pkce === null
            ? t(
                "The issuer does not list its PKCE methods; S256 is sent anyway.",
                "El emisor no lista sus métodos PKCE; se envía S256 de todos modos.",
                "O emissor não lista seus métodos PKCE; S256 é enviado mesmo assim.",
              )
            : pkce.includes("S256")
              ? t("S256 is offered.", "Se ofrece S256.", "S256 é oferecido.")
              : t(
                  "The issuer does not offer S256: turn it on for this client.",
                  "El emisor no ofrece S256: actívalo para este cliente.",
                  "O emissor não oferece S256: ative-o para este cliente.",
                ),
        ),
      )

      const keysName = t("Signing keys", "Claves de firma", "Chaves de assinatura")
      const offered = discovery.signingAlgorithms
      const usable = config.algorithms.filter(
        (algorithm) => offered === null || offered.includes(algorithm),
      )
      try {
        const { keys } = await fetchKeys(discovery)
        const types = new Set(usable.map((algorithm) => KEY_TYPES[algorithm.slice(0, 2)]))
        const matching = keys.keys.filter((key) => types.has(key.kty ?? "")).length
        checks.push(
          usable.length > 0 && matching > 0
            ? check(
                keysName,
                true,
                t(
                  `${matching} key(s) for ${usable.join(", ")}.`,
                  `${matching} clave(s) para ${usable.join(", ")}.`,
                  `${matching} chave(s) para ${usable.join(", ")}.`,
                ),
              )
            : check(
                keysName,
                false,
                t(
                  `The issuer signs with ${offered?.join(", ") ?? "unlisted algorithms"} and has no key for ${config.algorithms.join(", ")}: list one of its algorithms (never HS256).`,
                  `El emisor firma con ${offered?.join(", ") ?? "algoritmos no listados"} y no tiene clave para ${config.algorithms.join(", ")}: lista uno de sus algoritmos (nunca HS256).`,
                  `O emissor assina com ${offered?.join(", ") ?? "algoritmos não listados"} e não tem chave para ${config.algorithms.join(", ")}: liste um de seus algoritmos (nunca HS256).`,
                ),
              ),
        )
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        checks.push(
          check(
            keysName,
            false,
            t(
              `Its keys could not be read: ${reason}`,
              `No se pudieron leer sus claves: ${reason}`,
              `Não foi possível ler suas chaves: ${reason}`,
            ),
          ),
        )
      }

      // A made-up code: "invalid_grant" means the client got through, "invalid_client" that not.
      const client = t("Client", "Cliente", "Cliente")
      try {
        await exchange(config, discovery, {
          settings,
          redirectUri: "https://audit.invalid/api/auth/redirect/callback",
          query: new URLSearchParams({ code: "connection-test" }),
          nonce: "",
          codeVerifier: "connection-test-verifier-of-at-least-43-characters",
          authenticatedAfter: null,
          request: { ip: null, userAgent: null, platform: null, cookie: () => undefined },
        })
        checks.push(
          check(
            client,
            true,
            t(
              "The token endpoint accepts this client.",
              "El endpoint de tokens acepta este cliente.",
              "O endpoint de tokens aceita este cliente.",
            ),
          ),
        )
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        checks.push(
          check(
            client,
            false,
            t(
              `The token endpoint: ${reason}`,
              `El endpoint de tokens: ${reason}`,
              `O endpoint de tokens: ${reason}`,
            ),
          ),
        )
      }

      if (config.signOutThere) {
        const offeredPage = discovery.endSessionEndpoint !== null
        checks.push(
          check(
            t("Sign out there", "Cerrar sesión allí", "Sair lá"),
            offeredPage,
            offeredPage
              ? t(
                  "The issuer offers an end-session page.",
                  "El emisor ofrece una página de cierre de sesión.",
                  "O emissor oferece uma página de encerramento de sessão.",
                )
              : t(
                  "The issuer offers no end-session page: turn this off.",
                  "El emisor no ofrece página de cierre de sesión: desactiva esta opción.",
                  "O emissor não oferece página de encerramento de sessão: desative esta opção.",
                ),
          ),
        )
      }
      return checks
    },
  }
}
