/**
 * Infrastructure layers shared by every entry point: the server, the CLI and the search benchmark.
 */
import { inProcessEventBusLayer } from "@audit/infrastructure/events/in-process-event-bus"
import { blobStoreLayer } from "@audit/infrastructure/blob-store"
import { AppConfig, type AppConfigShape } from "@audit/application/shared/config"
import { secretsLayer } from "@audit/infrastructure/crypto"
import { APP_ROLE, databaseLayer } from "@audit/infrastructure/database"
import { outboundHttp } from "@audit/infrastructure/http"
import { idGeneratorLayer } from "@audit/infrastructure/ids"
import { instanceSignalsLayer } from "@audit/infrastructure/signals"
import { linkImagesLayer } from "@audit/infrastructure/components/link-images"
import { linkDirectoryLayer } from "@audit/application/components/links"
import { PersistenceLive } from "@audit/infrastructure/persistence/index"
import { argon2PasswordHasher } from "@audit/infrastructure/passwords/argon2"
import { authCipherLayer } from "@audit/infrastructure/auth/cipher"
import { hibpPasswordBreaches } from "@audit/infrastructure/passwords/hibp"
import { vapidConfig } from "@audit/infrastructure/push/vapid"
import { webPushTransport } from "@audit/infrastructure/push/web-push"
import { disabledMailer } from "@audit/infrastructure/mail/disabled"
import { smtpMailer } from "@audit/infrastructure/mail/smtp"
import { mediaProcessorLayer } from "@audit/infrastructure/media"
import { zipArchiveLayer } from "@audit/infrastructure/zip"
import { pgBossLayer } from "@audit/infrastructure/jobs"
import { Layer, Option, Redacted } from "effect"
import { jobDefinitions } from "@audit/application/jobs"
import { contributionsLayer } from "@audit/application/contributions"
import { featureJobs, featuresLayer } from "../features.ts"
import { observabilityLayer } from "@audit/infrastructure/observability"
import { componentBundlesLayer } from "@audit/infrastructure/components/bundles"
import { componentSchemasLayer } from "@audit/infrastructure/components/schemas"

/** Web push always has keys (env or generated per workspace); email stays off until SMTP is set. */
const notificationTransports = (config: AppConfigShape) =>
  Layer.mergeAll(
    webPushTransport(vapidConfig).pipe(Layer.provide(secretsLayer)),
    Option.match(Option.all({ smtp: config.smtpUrl, from: config.mailFrom }), {
      onNone: () => disabledMailer,
      onSome: ({ smtp, from }) => smtpMailer(Redacted.value(smtp), from),
    }),
  )

/** Infrastructure shared by every entry point; built once per process. */
export const makeInfrastructureLayer = (config: AppConfigShape) => {
  const base = Layer.mergeAll(
    Layer.succeed(AppConfig, config),
    databaseLayer({ url: config.databaseUrl, role: APP_ROLE }),
    observabilityLayer(config),
    idGeneratorLayer,
  )
  const services = Layer.mergeAll(
    PersistenceLive,
    inProcessEventBusLayer,
    blobStoreLayer,
    mediaProcessorLayer,
    zipArchiveLayer,
    hibpPasswordBreaches,
    argon2PasswordHasher,
    authCipherLayer,
    componentSchemasLayer,
    componentBundlesLayer,
    linkImagesLayer(),
    outboundHttp,
    secretsLayer,
    notificationTransports(config),
    pgBossLayer({
      url: config.databaseUrl,
      setupUrl: config.databaseMigratorUrl,
      jobs: [...jobDefinitions, ...featureJobs],
    }),
    contributionsLayer,
  )
  // The built-in features register into the same registries (`Contributions`, `ItemResolvers`).
  return linkDirectoryLayer.pipe(
    Layer.provideMerge(featuresLayer.pipe(Layer.provideMerge(services))),
    Layer.provideMerge(instanceSignalsLayer),
    Layer.provideMerge(base),
  )
}

/** Database, persistence and secrets only: enough to chain the trail without the job runner. */
export const makeTrailLayer = (config: AppConfigShape) =>
  Layer.mergeAll(PersistenceLive, secretsLayer).pipe(
    Layer.provideMerge(databaseLayer({ url: config.databaseUrl, role: APP_ROLE })),
    Layer.provide(Layer.succeed(AppConfig, config)),
  )

/**
 * What adopting a feature's data needs: the bundled packages, the owner's login and the trail for
 * its audit entry, no job runner.
 */
export const makeAdoptionLayer = (config: AppConfigShape) =>
  Layer.mergeAll(
    componentBundlesLayer,
    componentSchemasLayer,
    zipArchiveLayer,
    makeTrailLayer(config),
  ).pipe(Layer.provide(Layer.succeed(AppConfig, config)))
