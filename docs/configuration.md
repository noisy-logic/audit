# Configuration reference

audit reads all configuration from environment variables. Values are read at startup; restart the
server after changing them. Secret values are never written to logs.

## Required

| Variable                | Description                                                                                                                                                                                                                                                                    |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `AUDIT_URL`             | Public origin of the instance, for example `https://audit.example.com`. Used for links, cookies, the calendar feed, and passkey relying-party ID (host part). State-changing requests and WebSocket upgrades must carry this origin in `Origin`; others are refused with 403.  |
| `AUDIT_SECRET_KEY`      | Secret of at least 32 characters. Derives the keys that encrypt AI provider keys and that protect tokens. Startup fails with `AUDIT_SECRET_KEY must be at least 32 characters` if it is shorter. Losing it makes sealed AI keys unreadable; rotate with `audit rotate-secret`. |
| `DATABASE_URL`          | PostgreSQL connection string for the app login, for example `postgres://audit_app:…@postgres:5432/audit`. The server uses it for requests and cannot delete audit trail rows. The database needs the pgvector extension. Treated as a secret.                                  |
| `DATABASE_MIGRATOR_URL` | Optional. Connection string for the owner login that runs migrations, pg-boss setup, backup, and restore. Defaults to `DATABASE_URL`, which is the single-login setup for development. Treated as a secret.                                                                    |

## Server

| Variable                        | Default                       | Description                                                                                                                                                                                                                                                                                                    |
| ------------------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`                          | `3000`                        | HTTP listen port.                                                                                                                                                                                                                                                                                              |
| `DATA_DIR`                      | `./data`                      | Root for local state. Local files live in `${DATA_DIR}/files`; built-in backups default to `${DATA_DIR}/backups`.                                                                                                                                                                                              |
| `WEB_DIST`                      | `./apps/web/dist`             | Directory with the built web app that the server serves. The container image sets `/app/web/dist`.                                                                                                                                                                                                             |
| `MIGRATIONS_DIR`                | bundled `packages/db/drizzle` | Migration directory. The container image sets `/app/migrations`.                                                                                                                                                                                                                                               |
| `SETUP_TOKEN`                   | generated                     | Token for the first-run setup page at `/setup`. If unset, a random token is generated on each start until setup completes and its `/setup?token=…` link is written to `${DATA_DIR}/setup-link` (mode 0600), never to the logs. Set it when you need a stable value.                                            |
| `HSTS`                          | `true`                        | When `AUDIT_URL` starts with `https://`, every response carries `Strict-Transport-Security: max-age=31536000; includeSubDomains`; never sent on a plain `http://` URL. Set to `false` if your reverse proxy already sets the header, or if a subdomain of the same domain must stay reachable over plain HTTP. |
| `TRUST_PROXY`                   | `false`                       | Set to `true` only behind a reverse proxy that sets `x-forwarded-for`. The client IP is taken from the entry `TRUST_PROXY_HOPS` positions from the right, for rate limits, audit records and binding sessions to a network. When `false`, the header is ignored.                                               |
| `AUTH_SIGNIN_PER_IP_PER_MINUTE` | `30`                          | Sign-in attempts allowed per client IP per minute. People behind one office address share it, so keep it above the number who sign in at once. Repeated failures against one account are limited separately by the per-account lockout.                                                                        |
| `AUTH_PROVIDER`                 | unset                         | `builtin` puts the server in recovery mode: the configured sign-in provider is not used, nobody else signs in (sessions are kept), and only the owner gets in through `audit auth recover`. Unset it once the sign-in settings are fixed.                                                                      |
| `AUTH_ALLOW_PRIVATE_URLS`       | `false`                       | Allow sign-in provider URLs that point at private or loopback addresses. Link-local addresses are always refused.                                                                                                                                                                                              |
| `TRUST_PROXY_HOPS`              | `1`                           | Number of reverse proxies in front of the server that append to `x-forwarded-for`. Used only when `TRUST_PROXY=true`. Set it to the real proxy count so clients cannot spoof their address.                                                                                                                    |
| `AI_ALLOW_PRIVATE_BASE_URL`     | `false`                       | Allow AI provider base URLs that point at private or loopback addresses (for example a local model server); plain http is then accepted for those private hosts only. Off by default to prevent server-side request forgery.                                                                                   |
| `GITHUB_PRIVATE_HOSTS`          | unset                         | GitHub Enterprise Server hosts on your own network, separated by commas, that the GitHub component may reach at private addresses. Other Enterprise hosts must resolve to public addresses, to prevent server-side request forgery.                                                                            |
| `GIT_SHA`                       | unset                         | Optional build identifier shown in the admin overview.                                                                                                                                                                                                                                                         |

### Compression

Nothing to configure. The server compresses by itself:

- **The web app's files** are compressed once when the app is built (`bun run build:web`, and the
  container image), with brotli and gzip, next to each file of 1 KB or more (`app.js.br`,
  `app.js.gz`). The server sends the copy the browser accepts, with `Vary: Accept-Encoding`, the
  original's type and an `ETag` per encoding, so a reload gets a `304`. Hashed files under
  `/assets/` are cached for a year. Range requests get the plain file. A build without the copies
  is served plain.
- **Component files** (`/components/…`) are compressed on their first request and kept in memory.
- **API responses** (`/api/…`) of JSON or text over 1 KB are compressed on the fly at a cheap
  level (brotli 4, gzip 5), only for requests the app's own pages make (`Sec-Fetch-Site:
  same-origin`) and cookieless clients. Requests from other sites get them plain, so the
  response size cannot be used to guess its content (BREACH). Never compressed: Better Auth's
  routes (`/api/auth/…`), event streams, downloads, files and message documents served with their
  own `Content-Security-Policy`, and component hooks (`/hooks/…`).

A reverse proxy that compresses as well is fine: it leaves responses that already carry
`Content-Encoding` alone, and compresses the rest. There is no need to turn compression on in it.

## Storage

| Variable               | Default          | Description                                                                |
| ---------------------- | ---------------- | -------------------------------------------------------------------------- |
| `STORAGE_DRIVER`       | `local`          | `local` stores files under `DATA_DIR/files`. `s3` stores them in a bucket. |
| `S3_BUCKET`            | —                | Required when `STORAGE_DRIVER=s3`.                                         |
| `S3_ACCESS_KEY_ID`     | —                | Required when `STORAGE_DRIVER=s3`. Treated as a secret.                    |
| `S3_SECRET_ACCESS_KEY` | —                | Required when `STORAGE_DRIVER=s3`. Treated as a secret.                    |
| `S3_ENDPOINT`          | provider default | Endpoint for S3-compatible services.                                       |
| `S3_REGION`            | provider default | Bucket region.                                                             |

Backups do not include S3 file contents; back up the bucket with your provider. See
[backups and upgrades](/operations/backups-and-upgrades).

## Email

| Variable    | Default | Description                                                                                                               |
| ----------- | ------- | ------------------------------------------------------------------------------------------------------------------------- |
| `SMTP_URL`  | unset   | SMTP connection URL. Without it email is disabled and the email notification channel is unavailable. Treated as a secret. |
| `MAIL_FROM` | unset   | Sender address for outgoing mail.                                                                                         |

## Web push

| Variable            | Default   | Description                                 |
| ------------------- | --------- | ------------------------------------------- |
| `VAPID_PUBLIC_KEY`  | generated | VAPID public key.                           |
| `VAPID_PRIVATE_KEY` | generated | VAPID private key. Treated as a secret.     |
| `VAPID_SUBJECT`     | unset     | VAPID subject, usually a `mailto:` address. |

If the VAPID keys are not set, the server generates them per workspace and stores the private key
sealed with `AUDIT_SECRET_KEY`.

## Logging and telemetry

| Variable                      | Default                                          | Description                                                                                                      |
| ----------------------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `LOG_LEVEL`                   | `info`                                           | Minimum level: `all`, `trace`, `debug`, `info`, `warn`, `error`, `fatal`, `none`. Any other value fails startup. |
| `LOG_FORMAT`                  | `json` when `NODE_ENV=production`, else `pretty` | `json` or `pretty`.                                                                                              |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | unset                                            | When set, logs, metrics and traces are also exported over OTLP/HTTP. Console logging stays on.                   |
| `AUDIT_VERSION`               | `0.0.0`                                          | Service version reported to OpenTelemetry.                                                                       |

## Components

See [Components](./admin/components.md). An installed component can do anything the server can.

| Variable                  | Default             | Description                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `COMPONENTS`              | `true`              | `false` is safe mode: no component loads, and the owner can still list, disable and uninstall them.                                                                                                                                                                                                                                                                                                                                |
| `COMPONENT_UPLOADS`       | `false`             | `true` lets the owner upload component packages. Packages in `COMPONENTS_DIR` can always be installed.                                                                                                                                                                                                                                                                                                                             |
| `COMPONENTS_DIR`          | `./components/dist` | Folder of bundled component packages (`*.zip`), where the component builder writes them in development. The container image sets `/app/components`, built from the repository's `components/`.                                                                                                                                                                                                                                     |
| `COMPONENT_PRIVATE_HOSTS` | (none)              | Private addresses one component may reach (`host.net.fetch`), comma-separated `<component>=<host>:<port>` entries such as `assistant=ollama:11434` for a model server on the local network; plain http is then allowed for that port. Write an IPv6 address in brackets (`assistant=[fd00::7]:11434`). A bare host is refused at start, since it would open every port to every component. Link-local addresses are never reached. |

Installed packages are stored in the database. Each enabled one is unpacked to
`${DATA_DIR}/components/<sha256>` at start; that folder may be empty after a restart.

## Backups

| Variable     | Default               | Description                                                                                                                       |
| ------------ | --------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `BACKUP_DIR` | `${DATA_DIR}/backups` | Output directory for `audit backup`. When set, `audit serve` also warns at startup if no backup newer than 24 hours exists there. |

## Test and development only

These are not read by a production deployment.

| Variable                                   | Description                                                                     |
| ------------------------------------------ | ------------------------------------------------------------------------------- |
| `TEST_DATABASE_URL`                        | Database used by the test suite.                                                |
| `DATABASE_URL` default in `drizzle.config` | `postgres://audit:audit@127.0.0.1:5432/audit`, used by local migration tooling. |
