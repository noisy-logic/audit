/**
 * A company's own mail and password service as the sign-in provider, over a small JSON contract
 * (the admin guide has it in full, with an example service):
 *
 * - `POST /check` `{ email, password }`: `ok` with a stable `id` (never the address), a
 *   `second_step` with a `challenge`, `invalid`, `ended` or `locked`;
 * - `POST /second-step` `{ challenge, method, code }`: the same answers (optional);
 * - `POST /session` `{ id, session }`: `active` or `ended` (optional), asked in the background;
 * - `POST /sign-out` `{ id, session }` (optional).
 *
 * Every request is signed with the shared secret (`Audit-Signature`, HMAC-SHA256 over the time,
 * the path and the body), so only this server may ask. Field names can be mapped for a service
 * that already exists; answers by HTTP status alone are understood too.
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
import { createHmac, randomBytes } from "node:crypto"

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

/** `Audit-Signature` for a request: HMAC-SHA256 of `<timestamp>\n<path>\n<body>`. */
export const signature = (secret: string, timestamp: string, path: string, body: string) =>
  `v1=${createHmac("sha256", secret).update(`${timestamp}\n${path}\n${body}`).digest("hex")}`

export const readConfig = (
  settings: AuthSettings,
): Config | { readonly field: string; readonly message: string } => {
  const base = URL.parse(text(settings.baseUrl))
  if (
    base === null ||
    (base.protocol !== "https:" && base.protocol !== "http:") ||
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
    if (!(FIELD_NAMES as ReadonlyArray<string>).includes(ours) || !/^[\w.-]+$/.test(theirs)) {
      return {
        field: "fields",
        message: `"${line}" is not name=theirs, with name one of ${FIELD_NAMES.join(", ")}`,
      }
    }
    fields[ours as FieldName] = theirs
  }
  const reset = text(settings.resetUrl)
  const resetUrl = reset === "" ? null : URL.parse(reset)
  if (resetUrl !== null && resetUrl.protocol !== "https:" && resetUrl.protocol !== "http:") {
    return { field: "resetUrl", message: "Not an address" }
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

const parse = (response: AuthFetchResponse): unknown => {
  try {
    return JSON.parse(response.body)
  } catch {
    return undefined
  }
}

export const createProvider = (auth: ComponentAuth): AuthProviderDefinition => {
  /** A signed request to the service; its answer, or a throw for the server log. */
  const call = async (config: Pick<Config, "baseUrl" | "secret">, path: string, body: object) => {
    const url = new URL(`${config.baseUrl}${path}`)
    const json = JSON.stringify(body)
    const timestamp = String(Math.floor(Date.now() / 1000))
    return auth.fetch(url.toString(), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        "audit-timestamp": timestamp,
        "audit-signature": signature(config.secret, timestamp, url.pathname, json),
        "audit-request-id": randomBytes(16).toString("hex"),
      },
      body: json,
    })
  }

  /** The request body with the service's field names. */
  const named = (config: Config, values: Partial<Record<FieldName, unknown>>) =>
    Object.fromEntries(
      Object.entries(values).map(([name, value]) => [config.fields[name as FieldName], value]),
    )

  /** An answer to `/check` or `/second-step` as a step. */
  const stepOf = (
    config: Config,
    response: AuthFetchResponse,
    secondStepDone: boolean,
  ): AuthStep => {
    const body = parse(response)
    const field = (name: FieldName) => at(body, config.fields[name])
    const retryAfter = () => {
      const seconds = Number(field("retryAfter") ?? response.headers.get("retry-after"))
      return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : 60
    }
    if (response.status === 401 && at(body, "error") === "signature") {
      throw new Error("The service refused the signature: check the shared secret and the clocks")
    }
    if (response.status === 423 || response.status === 429) {
      return { kind: "limited", retryAfterSeconds: retryAfter() }
    }
    if (response.status === 401 || response.status === 403) return { kind: "invalid" }
    if (response.status !== 200) throw new Error(`The service answered ${response.status}`)
    const id = field("id")
    const status =
      text(field("status")) || (typeof id === "string" || typeof id === "number" ? "ok" : "")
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
        return { kind: "second_factor", methods, state: challenge }
      }
      case "ok": {
        if ((typeof id !== "string" && typeof id !== "number") || String(id) === "") {
          throw new Error(`The answer has no ${config.fields.id}`)
        }
        const email = field("email")
        const name = field("name")
        const session = field("session")
        const identity: AuthIdentity = {
          issuer: config.baseUrl,
          subject: String(id),
          email: typeof email === "string" ? email : null,
          emailVerified: field("emailVerified") === true,
          name: typeof name === "string" && name !== "" ? name : null,
          mfaAt: secondStepDone || field("mfa") === true ? new Date() : null,
          sessionRef: JSON.stringify({
            baseUrl: config.baseUrl,
            id: String(id),
            session: typeof session === "string" ? session : null,
          } satisfies SessionRef),
        }
        return { kind: "proven", identity }
      }
      default:
        throw new Error(`The answer's ${config.fields.status} is not one of the contract's`)
    }
  }

  const field = (
    name: string,
    kind: "text" | "url" | "boolean" | "secret" | "list",
    label: LocalizedText,
    help: LocalizedText,
    required = false,
  ) => ({ name, kind, label, help, required })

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
      field(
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
      field(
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
      field(
        "secondStep",
        "boolean",
        t("Second step", "Segundo paso", "Segunda etapa"),
        t(
          "On when the service may answer second_step and has /second-step.",
          "Actívalo si el servicio puede responder second_step y tiene /second-step.",
          "Ative se o serviço pode responder second_step e tem /second-step.",
        ),
      ),
      field(
        "sessionCheck",
        "boolean",
        t("Session check", "Comprobación de sesión", "Verificação de sessão"),
        t(
          "On when the service has /session: every 5 minutes this app asks whether the person is still active, so an ended account is out within that time. Off: sessions run until they end here.",
          "Actívalo si el servicio tiene /session: cada 5 minutos esta app pregunta si la persona sigue activa, así una cuenta terminada queda fuera en ese tiempo. Desactivado: las sesiones duran hasta que terminan aquí.",
          "Ative se o serviço tem /session: a cada 5 minutos este app pergunta se a pessoa continua ativa, então uma conta encerrada sai nesse tempo. Desativado: as sessões duram até terminarem aqui.",
        ),
      ),
      field(
        "signOut",
        "boolean",
        t("Sign-out there", "Cerrar sesión allí", "Sair lá também"),
        t(
          "On when the service has /sign-out, told whenever a session here ends.",
          "Actívalo si el servicio tiene /sign-out, que recibe aviso cada vez que termina una sesión aquí.",
          "Ative se o serviço tem /sign-out, avisado sempre que uma sessão termina aqui.",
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
          'Where "Forgot password" leads: your own page.',
          'Adónde lleva "Olvidé mi contraseña": tu propia página.',
          'Para onde "Esqueci a senha" leva: a sua própria página.',
        ),
      ),
      field(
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
      const response = await call(
        config,
        "/check",
        named(config, { email: person.email, password: proof.password }),
      )
      const step = stepOf(config, response, false)
      // A second step means the password was right, which is what this confirms.
      if (step.kind === "second_factor") return "ok"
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
      const response = await call(
        config,
        "/session",
        named(config, { id: ref.id, session: ref.session }),
      )
      if (response.status === 404 || response.status === 410) return "revoked"
      if (response.status !== 200) throw new Error(`The service answered ${response.status}`)
      return text(at(parse(response), config.fields.status)) === "active" ? "valid" : "revoked"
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
      const checks: Array<AuthCheck> = []
      const check = `${config.baseUrl}/check`
      let probe: AuthFetchResponse
      try {
        probe = await call(
          config,
          "/check",
          named(config, {
            email: "connection-test@audit.invalid",
            password: randomBytes(16).toString("hex"),
          }),
        )
      } catch (error) {
        return [failed(check, error)]
      }
      const body = parse(probe)
      if (probe.status === 401 && at(body, "error") === "signature") {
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
      if (probe.status === 404) {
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
        return [
          {
            name: reach,
            ok: false,
            message: t(
              `${check} answered ${probe.status}, not in the contract: ${error instanceof Error ? error.message : ""}`,
              `${check} respondió ${probe.status}, fuera del contrato: ${error instanceof Error ? error.message : ""}`,
              `${check} respondeu ${probe.status}, fora do contrato: ${error instanceof Error ? error.message : ""}`,
            ),
          },
        ]
      }
      checks.push(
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
      )
      if (config.sessionCheck) {
        const name = t(
          "Sessions can be checked",
          "Las sesiones se pueden comprobar",
          "As sessões podem ser verificadas",
        )
        const asked = await call(
          config,
          "/session",
          named(config, { id: "connection-test", session: null }),
        )
        const status = asked.status === 200 ? text(at(parse(asked), config.fields.status)) : ""
        checks.push(
          asked.status === 404 || asked.status === 410 || status === "ended"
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
                  `/session answered ${asked.status} ${status}: it should say ended for someone it does not know.`,
                  `/session respondió ${asked.status} ${status}: debería decir ended para alguien que no conoce.`,
                  `/session respondeu ${asked.status} ${status}: deveria dizer ended para alguém que não conhece.`,
                ),
              },
        )
      }
      return checks
    },
  }
}
