/**
 * Server configuration, read once from the environment at start.
 */
import type {
  AppConfigShape,
  ComponentPrivateHost,
  StorageConfig,
} from "@audit/application/shared/config"
import { Config, Effect, Option, Redacted, Schema } from "effect"

export class InvalidConfig extends Schema.TaggedError<InvalidConfig>()("InvalidConfig", {
  message: Schema.String,
}) {}

const PRIVATE_HOST_ENTRY = /^([a-z][a-z0-9-]{0,39})=(\[[0-9a-f:.]+\]|[a-z0-9.-]+):(\d{1,5})$/

/**
 * `COMPONENT_PRIVATE_HOSTS`: comma-separated `<component>=<host>:<port>` entries. A bare host
 * would open every port of it to every component, so it is refused with the form to use.
 */
export const parseComponentPrivateHosts = (raw: string) =>
  Effect.forEach(
    raw
      .split(",")
      .map((entry) => entry.trim().toLowerCase())
      .filter((entry) => entry.length > 0),
    (entry): Effect.Effect<ComponentPrivateHost, InvalidConfig> => {
      const match = PRIVATE_HOST_ENTRY.exec(entry)
      const port = Number(match?.[3])
      if (match === null || port < 1 || port > 65535) {
        return Effect.fail(
          new InvalidConfig({
            message: `COMPONENT_PRIVATE_HOSTS entry "${entry}" must be <component>=<host>:<port>, one component and one port each, such as assistant=ollama:11434 or assistant=[fd00::7]:11434`,
          }),
        )
      }
      return Effect.succeed({
        componentId: match[1]!,
        host: match[2]!.replace(/^\[(.*)\]$/, "$1"),
        port,
      })
    },
  )

const optionalString = (name: string) =>
  Config.String(name).pipe(Config.option, Config.map(Option.getOrUndefined))

const readStorage = (dataDir: string) =>
  Effect.gen(function* () {
    const driver = yield* Config.Literals(["local", "s3"], "STORAGE_DRIVER").pipe(
      Config.withDefault("local" as const),
    )
    if (driver === "local") return { driver, root: `${dataDir}/files` } satisfies StorageConfig
    return {
      driver,
      bucket: yield* Config.String("S3_BUCKET"),
      endpoint: yield* optionalString("S3_ENDPOINT"),
      region: yield* optionalString("S3_REGION"),
      accessKeyId: yield* Config.Redacted("S3_ACCESS_KEY_ID"),
      secretAccessKey: yield* Config.Redacted("S3_SECRET_ACCESS_KEY"),
    } satisfies StorageConfig
  })

/** Variables an earlier version read and this one does not, with what replaces each. */
const RETIRED_SETTINGS: Readonly<Record<string, string>> = {
  AI_ALLOW_PRIVATE_BASE_URL:
    "AI_ALLOW_PRIVATE_BASE_URL is no longer read: the assistant is a component now and reaches a model server on your own network only where COMPONENT_PRIVATE_HOSTS lists it, as assistant=<host>:<port> (such as assistant=ollama:11434). Until then it reaches public https providers only. Remove AI_ALLOW_PRIVATE_BASE_URL.",
}

/** What to tell an operator whose environment still sets a retired variable, one line each. */
export const retiredSettingWarnings = (
  env: Readonly<Record<string, string | undefined>>,
): ReadonlyArray<string> =>
  Object.entries(RETIRED_SETTINGS).flatMap(([name, warning]) =>
    env[name] === undefined ? [] : [warning],
  )

export const readAppConfig = Effect.gen(function* () {
  const dataDir = yield* Config.String("DATA_DIR").pipe(Config.withDefault("./data"))
  const secretKey = yield* Config.Redacted("AUDIT_SECRET_KEY")
  if (Redacted.value(secretKey).length < 32) {
    return yield* new InvalidConfig({ message: "AUDIT_SECRET_KEY must be at least 32 characters" })
  }
  const databaseUrl = yield* Config.Redacted("DATABASE_URL")
  const migratorUrl = yield* Config.Redacted("DATABASE_MIGRATOR_URL").pipe(Config.option)
  const config: AppConfigShape = {
    url: yield* Config.URL("AUDIT_URL"),
    port: yield* Config.Port("PORT").pipe(Config.withDefault(3000)),
    databaseUrl,
    databaseMigratorUrl: Option.getOrElse(migratorUrl, () => databaseUrl),
    secretKey,
    setupToken: yield* Config.Redacted("SETUP_TOKEN").pipe(Config.option),
    smtpUrl: yield* Config.Redacted("SMTP_URL").pipe(Config.option),
    mailFrom: yield* Config.String("MAIL_FROM").pipe(Config.option),
    vapidPublicKey: yield* Config.String("VAPID_PUBLIC_KEY").pipe(Config.option),
    vapidPrivateKey: yield* Config.Redacted("VAPID_PRIVATE_KEY").pipe(Config.option),
    vapidSubject: yield* Config.String("VAPID_SUBJECT").pipe(Config.option),
    storage: yield* readStorage(dataDir),
    dataDir,
    hsts: yield* Config.Boolean("HSTS").pipe(Config.withDefault(true)),
    trustProxy: yield* Config.Boolean("TRUST_PROXY").pipe(Config.withDefault(false)),
    trustProxyHops: yield* Config.Int("TRUST_PROXY_HOPS").pipe(Config.withDefault(1)),
    signInPerIpPerMinute: yield* Config.Int("AUTH_SIGNIN_PER_IP_PER_MINUTE").pipe(
      Config.withDefault(30),
    ),
    authAllowPrivateUrls: yield* Config.Boolean("AUTH_ALLOW_PRIVATE_URLS").pipe(
      Config.withDefault(false),
    ),
    authRecovery: Option.isSome(
      yield* Config.Literals(["builtin"], "AUTH_PROVIDER").pipe(Config.option),
    ),
    logLevel: yield* Config.String("LOG_LEVEL").pipe(Config.withDefault("info")),
    otelEndpoint: yield* Config.String("OTEL_EXPORTER_OTLP_ENDPOINT").pipe(Config.option),
    webDist: yield* Config.String("WEB_DIST").pipe(Config.withDefault("./apps/web/dist")),
    components: yield* Config.Boolean("COMPONENTS").pipe(Config.withDefault(true)),
    componentUploads: yield* Config.Boolean("COMPONENT_UPLOADS").pipe(Config.withDefault(false)),
    componentsDir: yield* Config.String("COMPONENTS_DIR").pipe(
      Config.withDefault("./components/dist"),
    ),
    componentPrivateHosts: yield* parseComponentPrivateHosts(
      yield* Config.String("COMPONENT_PRIVATE_HOSTS").pipe(Config.withDefault("")),
    ),
  }
  return config
})
