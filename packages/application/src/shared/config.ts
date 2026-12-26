/**
 * Server configuration port: the settings read once from the environment at start.
 */
import { Context, type Option, type Redacted } from "effect"

export interface S3Config {
  readonly driver: "s3"
  readonly bucket: string
  readonly endpoint: string | undefined
  readonly region: string | undefined
  readonly accessKeyId: Redacted.Redacted
  readonly secretAccessKey: Redacted.Redacted
}

export type StorageConfig = { readonly driver: "local"; readonly root: string } | S3Config

export interface AppConfigShape {
  /** Public URL for links, cookies and the ICS feed. */
  readonly url: URL
  readonly port: number
  readonly databaseUrl: Redacted.Redacted
  /** Owner login for migrations, backups and restores. Defaults to DATABASE_URL (single-login setups). */
  readonly databaseMigratorUrl: Redacted.Redacted
  /** 32+ random bytes; derives the keys for AI-key encryption and tokens. */
  readonly secretKey: Redacted.Redacted
  readonly setupToken: Option.Option<Redacted.Redacted>
  readonly smtpUrl: Option.Option<Redacted.Redacted>
  readonly mailFrom: Option.Option<string>
  readonly vapidPublicKey: Option.Option<string>
  readonly vapidPrivateKey: Option.Option<Redacted.Redacted>
  readonly vapidSubject: Option.Option<string>
  readonly storage: StorageConfig
  readonly dataDir: string
  /** Sends Strict-Transport-Security when `url` is HTTPS; off when the proxy sets it or HTTP must keep working. */
  readonly hsts: boolean
  readonly trustProxy: boolean
  /** Proxy hops appended after the client when `trustProxy` is set; the client IP is the hop this many from the right. */
  readonly trustProxyHops: number
  /** Sign-in attempts allowed per client IP per minute; each account also has its own lockout. */
  readonly signInPerIpPerMinute: number
  /** Lets sign-in provider URLs point at private or loopback addresses (never link-local). */
  readonly authAllowPrivateUrls: boolean
  /**
   * `AUTH_PROVIDER=builtin`: recovery mode. The configured provider is not used; only the owner
   * signs in, through a one-time link from `audit auth recover`, into the auth settings.
   */
  readonly authRecovery: boolean
  readonly logLevel: string
  readonly otelEndpoint: Option.Option<string>
  /** Directory of the built web app, served for every path not handled by the server. */
  readonly webDist: string
  /** `COMPONENTS=false` is safe mode: no component loads, and the list still works. */
  readonly components: boolean
  /** Whether the owner may upload component packages; bundled ones can always be installed. */
  readonly componentUploads: boolean
  /** Folder of bundled component packages (`*.zip`). */
  readonly componentsDir: string
  /**
   * Private addresses components may reach (`host.net.fetch`), each for one component and one
   * port, as the operator listed them: `assistant=ollama:11434`.
   */
  readonly componentPrivateHosts: ReadonlyArray<ComponentPrivateHost>
}

/** One `COMPONENT_PRIVATE_HOSTS` entry: `componentId` may reach `host` on `port`, private or not. */
export interface ComponentPrivateHost {
  readonly componentId: string
  /** Lowercase, without brackets around an IPv6 address. */
  readonly host: string
  readonly port: number
}

export class AppConfig extends Context.Service<AppConfig, AppConfigShape>()(
  "@audit/application/AppConfig",
) {}
