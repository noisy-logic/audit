/**
 * A company's own mail and password service as the sign-in provider, over a small JSON contract
 * (the admin guide has it in full; `example/service.ts` implements it):
 *
 * - `POST /check` `{ email, password, id? }`: `ok` with a stable `id` (never the address), a
 *   `second_step` with a `challenge`, `invalid`, `ended` or `locked`. With `id` (when someone
 *   confirms it is them) the password must be that person's, whatever their address is now;
 * - `POST /second-step` `{ challenge, method, code }`: the same answers (optional);
 * - `POST /session` `{ id, session }`: `active` or `ended` (optional), asked in the background;
 * - `POST /sign-out` `{ id, session }` (optional).
 *
 * Both directions are signed with the shared secret, so only this server may ask and only the
 * service may answer yes:
 * - a request carries `Audit-Timestamp`, `Audit-Request-Id` and `Audit-Signature: v1=<hex>`,
 *   HMAC-SHA256 of `<timestamp>\n<request id>\n<path>\n<body>`; the service refuses one more
 *   than 5 minutes off or with a request id it has seen, with `401 {"error":"signature"}`;
 * - every answer carries `Audit-Signature: v1=<hex>`, HMAC-SHA256 of `<request id>\n<body>`,
 *   refusals too (401, 403, 423); only a 429 may come by status alone.
 *
 * Field names can be mapped for a service that already exists. Anything else (no answer, a slow
 * or broken one, a status outside the contract, a refusal or a 404 that is not signed, as a
 * proxy or a firewall answers) is "unavailable": sign-in answers 503, counts against nobody, and
 * nobody is signed out for it.
 */
import type { LocalizedText } from "@audit/component-sdk/manifest"
import type {
  AuthCheck,
  AuthFetchResponse,
  AuthIdentity,
  AuthProviderDefinition,
  AuthSettings,
  AuthStep,
  ComponentAuth,
} from "@audit/component-sdk/server"
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"

const t = (en: string, es: string, pt: string): LocalizedText => ({ en, es, "pt-BR": pt })

const REVALIDATE_SECONDS = 300

/** The names the contract uses, each mappable to the service's own (`name=theirs`). */
export const FIELD_NAMES = [
  "email",
  "password",
  "id",
  "emailVerified",
  "name",
  "mfa",
  "session",
  "status",
  "challenge",
  "methods",
  "method",
  "code",
  "retryAfter",
] as const
type FieldName = (typeof FIELD_NAMES)[number]

interface Config {
  readonly baseUrl: string
  readonly secret: string
  readonly secondStep: boolean
  readonly sessionCheck: boolean
  readonly signOut: boolean
  readonly resetUrl: string | null
  readonly fields: Readonly<Record<FieldName, string>>
}

interface SessionRef {
  readonly baseUrl: string
  readonly id: string
  readonly session: string | null
}

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "")

/** The contract's paths, appended to the service's address. */
export type ContractPath = "/check" | "/second-step" | "/session" | "/sign-out"

const hmac = (secret: string, signed: string) =>
  `v1=${createHmac("sha256", secret).update(signed).digest("hex")}`

/** `Audit-Signature` of a request: HMAC-SHA256 of `<timestamp>\n<request id>\n<path>\n<body>`. */
export const requestSignature = (
  secret: string,
  timestamp: string,
  requestId: string,
  path: ContractPath,
  body: string,
) => hmac(secret, `${timestamp}\n${requestId}\n${path}\n${body}`)

/** `Audit-Signature` of a 200 answer: HMAC-SHA256 of `<request id>\n<body>`. */
export const answerSignature = (secret: string, requestId: string, body: string) =>
  hmac(secret, `${requestId}\n${body}`)

/**
 * Segments of a field name that would reach an object's prototype, never a field. A Set, since
 * these very names are what an object lookup gets wrong.
 */
const PROTOTYPE_KEYS: ReadonlySet<string> = new Set(["__proto__", "prototype", "constructor"])

const sameText = (a: string, b: string) => {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

export const readConfig = (
  settings: AuthSettings,
): Config | { readonly field: string; readonly message: string } => {
  const base = URL.parse(text(settings.baseUrl))
  if (
    base === null ||
    (base.protocol !== "https:" && base.protocol !== "http:") ||
    base.username !== "" ||
    base.password !== "" ||
    base.search !== "" ||
    base.hash !== ""
  ) {
    return {
      field: "baseUrl",
      message: "The address of the service, such as https://login.example.com/audit",
    }
  }
  const secret = text(settings.secret)
  if (secret.length < 32) {
    return { field: "secret", message: "A shared secret of at least 32 characters" }
  }
  const fields = Object.fromEntries(FIELD_NAMES.map((name) => [name, name])) as Record<
    FieldName,
    string
  >
  for (const line of (settings.fields as ReadonlyArray<string> | undefined) ?? []) {
    if (line.trim() === "") continue
    const [ours = "", theirs = ""] = line.split("=").map((part) => part.trim())
    if (
      !(FIELD_NAMES as ReadonlyArray<string>).includes(ours) ||
      !/^[\w.-]+$/.test(theirs) ||
      theirs.split(".").some((segment) => segment === "" || PROTOTYPE_KEYS.has(segment))
    ) {
      return {
        field: "fields",
        message: `"${line}" is not name=theirs, with name one of ${FIELD_NAMES.join(", ")}`,
      }
    }
    fields[ours as FieldName] = theirs
  }
  const reset = text(settings.resetUrl)
  const resetUrl = reset === "" ? null : URL.parse(reset)
  if (
    resetUrl !== null &&
    ((resetUrl.protocol !== "https:" && resetUrl.protocol !== "http:") ||
      resetUrl.username !== "" ||
      resetUrl.password !== "")
  ) {
    return { field: "resetUrl", message: "Not an address, or one with a user or password in it" }
  }
  return {
    baseUrl: base.toString().replace(/\/+$/, ""),
    secret,
    secondStep: settings.secondStep === true,
    sessionCheck: settings.sessionCheck === true,
    signOut: settings.signOut === true,
    resetUrl: resetUrl === null ? null : resetUrl.toString(),
    fields,
  }
}

const configOf = (settings: AuthSettings): Config => {
  const config = readConfig(settings)
  if ("field" in config) throw new Error(`Settings are not valid: ${config.field}`)
  return config
}

/** A value at a dotted path (`user.id`) of an answer. */
const at = (body: unknown, path: string): unknown => {
  let value = body
  for (const key of path.split(".")) {
    if (typeof value !== "object" || value === null) return undefined
    value = (value as Readonly<Record<string, unknown>>)[key]
  }
  return value
}

/** Sets a value at a dotted path of a request body, making the objects on the way. */
const put = (body: Record<string, unknown>, path: string, value: unknown) => {
  const keys = path.split(".")
  const last = keys.pop() ?? path
  let target = body
  for (const key of keys) {
    const next = target[key]
    target[key] = typeof next === "object" && next !== null ? next : {}
    target = target[key] as Record<string, unknown>
  }
  target[last] = value
}

const parse = (response: AuthFetchResponse): unknown => {
  try {
    return JSON.parse(response.body)
  } catch {
    return undefined
  }
}

/** A request this provider made and the answer to it. */
interface Answer {
  readonly response: AuthFetchResponse
  /** Whether the answer carries the service's signature for this request. */
  readonly signed: boolean
}

/** The request body with the service's field names. */
const named = (config: Config, values: Partial<Record<FieldName, unknown>>) => {
  const body: Record<string, unknown> = {}
  for (const [name, value] of Object.entries(values)) {
    put(body, config.fields[name as FieldName], value)
  }
  return body
}

/** A 200 answer's body, which only the service can have signed; anything else throws. */
const signedBody = ({ response, signed }: Answer) => {
  if (response.status !== 200) throw new Error(`The service answered ${response.status}`)
  if (!signed) {
    throw new Error("The answer is not signed with the shared secret: is it the service?")
  }
  return parse(response)
}

/**
 * The person an answer's `id` names, as text; null without one. A number past 2^53 - 1 may be read
 * rounded, the same as its neighbours, so it is refused: such ids must come as text.
 */
const subjectOf = (config: Config, id: unknown) => {
  if (typeof id === "string") return id === "" ? null : id
  if (typeof id !== "number") return null
  if (!Number.isSafeInteger(id)) {
    throw new Error(`The answer's ${config.fields.id} is a number too large to keep exactly`)
  }
  return String(id)
}

/** An answer to `/check` or `/second-step` as a step. */
const stepOf = (config: Config, answer: Answer, secondStepDone: boolean): AuthStep => {
  const { response } = answer
  const body = parse(response)
  const field = (name: FieldName) => at(body, config.fields[name])
  const retryAfter = () => {
    const seconds = Number(field("retryAfter") ?? response.headers.get("retry-after"))
    return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : 60
  }
  if (response.status === 401 && at(body, "error") === "signature") {
    throw new Error("The service refused the signature: check the shared secret and the clocks")
  }
  // A proxy's rate limit means "later" as much as the service's; it counts against nobody.
  if (response.status === 429) return { kind: "limited", retryAfterSeconds: retryAfter() }
  // A refusal counts against the account, so only the service's own, signed, is one.
  if (response.status === 401 || response.status === 403 || response.status === 423) {
    if (!answer.signed) {
      throw new Error(`A ${response.status} not signed with the shared secret: is it the service?`)
    }
    return response.status === 423
      ? { kind: "limited", retryAfterSeconds: retryAfter() }
      : { kind: "invalid" }
  }
  signedBody(answer)
  const id = field("id")
  const given = field("status")
  // Only a status left out entirely means "ok" when there is an id; false, 0 or null (a mapped
  // field such as `active` that says no) is not text, so the answer is not one of the contract's.
  if (given !== undefined && typeof given !== "string") {
    throw new Error(`The answer's ${config.fields.status} is not text`)
  }
  const status = given ?? (typeof id === "string" || typeof id === "number" ? "ok" : "")
  switch (status) {
    case "invalid":
    case "ended":
      return { kind: "invalid" }
    case "locked":
      return { kind: "limited", retryAfterSeconds: retryAfter() }
    case "second_step": {
      const challenge = field("challenge")
      if (!config.secondStep || typeof challenge !== "string" || challenge === "") {
        throw new Error("The service asked for a second step this app is not set up for")
      }
      const offered = field("methods")
      const methods =
        Array.isArray(offered) && offered.includes("backup_code")
          ? (["totp", "backup_code"] as const)
          : (["totp"] as const)
      const subject = subjectOf(config, id)
      return {
        kind: "second_factor",
        methods,
        state: challenge,
        ...(subject === null ? {} : { subject }),
      }
    }
    case "ok": {
      const subject = subjectOf(config, id)
      if (subject === null) throw new Error(`The answer has no ${config.fields.id}`)
      const email = field("email")
      const name = field("name")
      const session = field("session")
      const identity: AuthIdentity = {
        issuer: config.baseUrl,
        subject,
        email: typeof email === "string" ? email : null,
        emailVerified: field("emailVerified") === true,
        name: typeof name === "string" && name !== "" ? name : null,
        mfaAt: secondStepDone || field("mfa") === true ? new Date() : null,
        sessionRef: JSON.stringify({
          baseUrl: config.baseUrl,
          id: subject,
          session: typeof session === "string" ? session : null,
        } satisfies SessionRef),
      }
      return { kind: "proven", identity }
    }
    default:
      throw new Error(`The answer's ${config.fields.status} is not one of the contract's`)
  }
}

const settingField = (
  name: string,
  kind: "text" | "url" | "boolean" | "secret" | "list",
  label: LocalizedText,
  help: LocalizedText,
  required = false,
) => ({ name, kind, label, help, required })

export const createProvider = (auth: ComponentAuth): AuthProviderDefinition => {
  /**
   * A signed request to the service and its answer; a throw (for the server log) when it could not
   * be had. `signWith` replaces the secret, for the connection test's wrongly signed request.
   */
  const call = async (
    config: Pick<Config, "baseUrl" | "secret">,
    path: ContractPath,
    body: object,
    signWith = config.secret,
  ): Promise<Answer> => {
    const json = JSON.stringify(body)
    const timestamp = String(Math.floor(Date.now() / 1000))
    const requestId = randomBytes(16).toString("hex")
    const response = await auth.fetch(`${config.baseUrl}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        "audit-timestamp": timestamp,
        "audit-request-id": requestId,
        "audit-signature": requestSignature(signWith, timestamp, requestId, path, json),
      },
      body: json,
    })
    const signedAs = response.headers.get("audit-signature") ?? ""
    return {
      response,
      signed: sameText(signedAs, answerSignature(config.secret, requestId, response.body)),
    }
  }

  const reach = t("The service answers", "El servicio responde", "O serviço responde")

  const failed = (url: string, error: unknown): AuthCheck => {
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? String(error.code)
        : "network"
    const hints: Record<string, LocalizedText> = {
      private: t(
        `${url} is a private address: set AUTH_ALLOW_PRIVATE_URLS=true on this server to allow it.`,
        `${url} es una dirección privada: define AUTH_ALLOW_PRIVATE_URLS=true en este servidor para permitirla.`,
        `${url} é um endereço privado: defina AUTH_ALLOW_PRIVATE_URLS=true neste servidor para permiti-lo.`,
      ),
      plain_http: t(
        `${url} uses plain http on a public address: use https.`,
        `${url} usa http sin cifrar en una dirección pública: usa https.`,
        `${url} usa http sem criptografia em um endereço público: use https.`,
      ),
      redirect: t(
        `${url} answered with a redirect, which is not followed: give its final address.`,
        `${url} respondió con una redirección, que no se sigue: indica su dirección final.`,
        `${url} respondeu com um redirecionamento, que não é seguido: informe o endereço final.`,
      ),
      timeout: t(
        `${url} did not answer within 10 seconds.`,
        `${url} no respondió en 10 segundos.`,
        `${url} não respondeu em 10 segundos.`,
      ),
    }
    return {
      name: reach,
      ok: false,
      message:
        hints[code] ??
        t(
          `${url} could not be reached (${code}).`,
          `No se pudo conectar con ${url} (${code}).`,
          `Não foi possível conectar a ${url} (${code}).`,
        ),
    }
  }

  return {
    label: t(
      "Your company's password service",
      "El servicio de contraseñas de tu empresa",
      "O serviço de senhas da sua empresa",
    ),
    fields: [
      settingField(
        "baseUrl",
        "url",
        t("Address of the service", "Dirección del servicio", "Endereço do serviço"),
        t(
          "Where the service answers; /check and the other paths are added to it. Changing it later is a switch: everyone links again.",
          "Donde responde el servicio; /check y las demás rutas se añaden a ella. Cambiarla después es un cambio de proveedor: todos se vinculan de nuevo.",
          "Onde o serviço responde; /check e os outros caminhos são somados a ele. Mudá-lo depois é uma troca de provedor: todos se vinculam de novo.",
        ),
        true,
      ),
      settingField(
        "secret",
        "secret",
        t("Shared secret", "Secreto compartido", "Segredo compartilhado"),
        t(
          "At least 32 random characters, the same on the service: every request is signed with it (Audit-Signature). Stored encrypted and never shown again.",
          "Al menos 32 caracteres aleatorios, los mismos en el servicio: cada petición se firma con él (Audit-Signature). Se guarda cifrado y no se vuelve a mostrar.",
          "Pelo menos 32 caracteres aleatórios, os mesmos no serviço: cada pedido é assinado com ele (Audit-Signature). Guardado criptografado e nunca mais exibido.",
        ),
        true,
      ),
      settingField(
        "secondStep",
        "boolean",
        t("Second step", "Segundo paso", "Segunda etapa"),
        t(
          "On when the service may answer second_step and has /second-step.",
          "Actívalo si el servicio puede responder second_step y tiene /second-step.",
          "Ative se o serviço pode responder second_step e tem /second-step.",
        ),
      ),
      settingField(
        "sessionCheck",
        "boolean",
        t("Session check", "Comprobación de sesión", "Verificação de sessão"),
        t(
          "On when the service has /session: every 5 minutes this app asks whether the person is still active, so an ended account is out within that time. Off: sessions run until they end here.",
          "Actívalo si el servicio tiene /session: cada 5 minutos esta app pregunta si la persona sigue activa, así una cuenta terminada queda fuera en ese tiempo. Desactivado: las sesiones duran hasta que terminan aquí.",
          "Ative se o serviço tem /session: a cada 5 minutos este app pergunta se a pessoa continua ativa, então uma conta encerrada sai nesse tempo. Desativado: as sessões duram até terminarem aqui.",
        ),
      ),
      settingField(
        "signOut",
        "boolean",
        t("Sign-out there", "Cerrar sesión allí", "Sair lá também"),
        t(
          "On when the service has /sign-out, told whenever a session here ends.",
          "Actívalo si el servicio tiene /sign-out, que recibe aviso cada vez que termina una sesión aquí.",
          "Ative se o serviço tem /sign-out, avisado sempre que uma sessão termina aqui.",
        ),
      ),
      settingField(
        "resetUrl",
        "url",
        t(
          "Password reset page",
          "Página para restablecer la contraseña",
          "Página de redefinição de senha",
        ),
        t(
          'Where "Forgot password" leads: your own page.',
          'Adónde lleva "Olvidé mi contraseña": tu propia página.',
          'Para onde "Esqueci a senha" leva: a sua própria página.',
        ),
      ),
      settingField(
        "fields",
        "list",
        t("Field names", "Nombres de campos", "Nomes de campos"),
        t(
          `For a service that already exists: one name=theirs per line, such as id=user_id or id=user.uuid. Names: ${FIELD_NAMES.join(", ")}.`,
          `Para un servicio que ya existe: un nombre=suyo por línea, como id=user_id o id=user.uuid. Nombres: ${FIELD_NAMES.join(", ")}.`,
          `Para um serviço que já existe: um nome=deles por linha, como id=user_id ou id=user.uuid. Nomes: ${FIELD_NAMES.join(", ")}.`,
        ),
      ),
    ],
    configure: async (settings) => {
      const config = readConfig(settings)
      if ("field" in config) return { problem: config }
      return {
        settings: {
          baseUrl: config.baseUrl,
          secret: config.secret,
          secondStep: config.secondStep,
          sessionCheck: config.sessionCheck,
          signOut: config.signOut,
          resetUrl: config.resetUrl ?? "",
          fields: FIELD_NAMES.filter((name) => config.fields[name] !== name).map(
            (name) => `${name}=${config.fields[name]}`,
          ),
        },
        issuer: config.baseUrl,
      }
    },
    describe: (settings) => {
      const config = configOf(settings)
      return {
        methods: [
          {
            kind: "credentials",
            ...(config.resetUrl === null ? {} : { resetUrl: config.resetUrl }),
          },
        ],
        secondFactor: config.secondStep ? ["totp", "backup_code"] : [],
      }
    },
    reportsMfa: true,
    revalidateEverySeconds: REVALIDATE_SECONDS,

    signIn: async (credentials, settings) => {
      const config = configOf(settings)
      const response = await call(
        config,
        "/check",
        named(config, { email: credentials.email, password: credentials.password }),
      )
      return stepOf(config, response, false)
    },

    secondFactor: async (input, settings) => {
      const config = configOf(settings)
      if (!config.secondStep) return { kind: "invalid" }
      const response = await call(
        config,
        "/second-step",
        named(config, { challenge: input.state, method: input.method, code: input.code }),
      )
      return stepOf(config, response, true)
    },

    reauthenticate: async (person, proof, settings) => {
      if (proof.password === undefined) return "needs_password"
      const config = configOf(settings)
      // With the id, so someone whose address changed there still confirms with their password.
      const answer = await call(
        config,
        "/check",
        named(config, { email: person.email, password: proof.password, id: person.subject }),
      )
      const step = stepOf(config, answer, false)
      // A second step means the password was right; it confirms only the person it names.
      if (step.kind === "second_factor") return step.subject === person.subject ? "ok" : "wrong"
      if (step.kind !== "proven") return "wrong"
      if (step.identity.sessionRef !== null) {
        const ref = JSON.parse(step.identity.sessionRef) as SessionRef
        if (config.signOut) {
          await call(
            config,
            "/sign-out",
            named(config, { id: ref.id, session: ref.session }),
          ).catch(() => undefined)
        }
      }
      return step.identity.subject === person.subject ? "ok" : "wrong"
    },

    revalidate: async (sessionRef, settings) => {
      const config = configOf(settings)
      if (!config.sessionCheck) return "valid"
      const ref = JSON.parse(sessionRef) as SessionRef
      // A session of another configuration is not this one's to vouch for.
      if (ref.baseUrl !== config.baseUrl) return "revoked"
      const answer = await call(
        config,
        "/session",
        named(config, { id: ref.id, session: ref.session }),
      )
      // Only the service's signed word ends a session; a proxy's 404 is no answer.
      const status = text(at(signedBody(answer), config.fields.status))
      if (status === "active") return "valid"
      if (status === "ended") return "revoked"
      throw new Error(`The answer's ${config.fields.status} is not one of the contract's`)
    },

    endSession: async (sessionRef, settings) => {
      // Signed with the secret of the configuration that signs people in now, if any.
      if (settings === null) return
      const config = configOf(settings)
      const ref = JSON.parse(sessionRef) as SessionRef
      if (!config.signOut || ref.baseUrl !== config.baseUrl) return
      await call(config, "/sign-out", named(config, { id: ref.id, session: ref.session }))
    },

    checkConnection: async (settings) => {
      const config = configOf(settings)
      const check = `${config.baseUrl}/check`
      const probeBody = () =>
        named(config, {
          email: "connection-test@audit.invalid",
          password: randomBytes(16).toString("hex"),
        })
      let probe: Answer
      try {
        probe = await call(config, "/check", probeBody())
      } catch (error) {
        return [failed(check, error)]
      }
      const refusedSignature = (answer: Answer) =>
        answer.response.status === 401 && at(parse(answer.response), "error") === "signature"
      if (refusedSignature(probe)) {
        return [
          {
            name: reach,
            ok: false,
            message: t(
              "The service refused this app's signature: the shared secret differs, or the clocks are more than 5 minutes apart.",
              "El servicio rechazó la firma de esta app: el secreto compartido no coincide, o los relojes difieren en más de 5 minutos.",
              "O serviço recusou a assinatura deste app: o segredo compartilhado difere, ou os relógios estão mais de 5 minutos fora.",
            ),
          },
        ]
      }
      if (probe.response.status === 404) {
        return [
          {
            name: reach,
            ok: false,
            message: t(
              `Nothing answers at ${check}: check the address.`,
              `Nada responde en ${check}: revisa la dirección.`,
              `Nada responde em ${check}: confira o endereço.`,
            ),
          },
        ]
      }
      let refused: boolean
      try {
        refused = stepOf(config, probe, false).kind === "invalid"
      } catch (error) {
        const reason = error instanceof Error ? error.message : ""
        return [
          {
            name: reach,
            ok: false,
            message: t(
              `${check} answered ${probe.response.status}, not as the contract says: ${reason}`,
              `${check} respondió ${probe.response.status}, no como dice el contrato: ${reason}`,
              `${check} respondeu ${probe.response.status}, não como diz o contrato: ${reason}`,
            ),
          },
        ]
      }
      const checks: Array<AuthCheck> = [
        refused
          ? {
              name: reach,
              ok: true,
              message: t(
                `${check} checks credentials and refuses a made-up address.`,
                `${check} comprueba credenciales y rechaza una dirección inventada.`,
                `${check} verifica credenciais e recusa um endereço inventado.`,
              ),
            }
          : {
              name: reach,
              ok: false,
              message: t(
                `${check} did not refuse a made-up address and password.`,
                `${check} no rechazó una dirección y contraseña inventadas.`,
                `${check} não recusou um endereço e senha inventados.`,
              ),
            },
      ]

      // A service that answers whoever asks would let anyone who reaches it check passwords.
      const verifies = t(
        "The service checks signatures",
        "El servicio comprueba las firmas",
        "O serviço verifica as assinaturas",
      )
      const forged = await call(config, "/check", probeBody(), randomBytes(32).toString("hex"))
        .then(refusedSignature)
        .catch(() => false)
      checks.push({
        name: verifies,
        ok: forged,
        message: forged
          ? t(
              "A request signed with another secret is refused.",
              "Una petición firmada con otro secreto se rechaza.",
              "Um pedido assinado com outro segredo é recusado.",
            )
          : t(
              'A request signed with another secret was not refused with 401 {"error":"signature"}: the service must check Audit-Signature.',
              'Una petición firmada con otro secreto no se rechazó con 401 {"error":"signature"}: el servicio debe comprobar Audit-Signature.',
              'Um pedido assinado com outro segredo não foi recusado com 401 {"error":"signature"}: o serviço deve verificar Audit-Signature.',
            ),
      })

      if (config.sessionCheck) {
        const name = t(
          "Sessions can be checked",
          "Las sesiones se pueden comprobar",
          "As sessões podem ser verificadas",
        )
        let status: string
        try {
          const asked = await call(
            config,
            "/session",
            named(config, { id: "connection-test", session: null }),
          )
          status = text(at(signedBody(asked), config.fields.status))
        } catch (error) {
          status = error instanceof Error ? error.message : "no answer"
        }
        checks.push(
          status === "ended"
            ? {
                name,
                ok: true,
                message: t(
                  "/session answers for a made-up person that they are not active.",
                  "/session responde que una persona inventada no está activa.",
                  "/session responde que uma pessoa inventada não está ativa.",
                ),
              }
            : {
                name,
                ok: false,
                message: t(
                  `/session should say ended for someone it does not know, not: ${status}`,
                  `/session debería decir ended para alguien que no conoce, no: ${status}`,
                  `/session deveria dizer ended para alguém que não conhece, não: ${status}`,
                ),
              },
        )
      }
      return checks
    },
  }
}
