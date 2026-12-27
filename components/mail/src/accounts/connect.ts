/**
 * Opens IMAP and SMTP connections. Every host name goes through `host.net.resolvePublic` and the
 * connection is made to the address it returns, with the original name for SNI and the
 * certificate check. TLS 1.2 or newer is required; STARTTLS ports must upgrade or fail.
 */
import type { ComponentNet } from "@audit/component-sdk/server"
import { ImapFlow } from "imapflow"
import type { Readable } from "node:stream"
import { createTransport } from "nodemailer"
import type { Mail } from "nodemailer"
import SMTPConnection from "nodemailer/lib/smtp-connection"
import { imapAuth, type MailAuth, smtpAuth } from "./auth.ts"
import type { Dial } from "../options.ts"
import { type Endpoint, IMAP_PORTS, SMTP_PORTS } from "./endpoints.ts"

export type ConnectErrorCode = "host_not_allowed" | "auth_failed" | "tls_failed" | "unreachable"

export class ConnectError extends Error {
  constructor(
    readonly code: ConnectErrorCode,
    readonly service: "imap" | "smtp",
    message: string,
  ) {
    super(message)
  }
}

export interface Dialer {
  readonly net: Pick<ComponentNet, "resolvePublic">
  /** Name the SMTP client greets with: the app's own host name. */
  readonly greeting: string
  readonly ca?: ReadonlyArray<string>
  readonly dial?: Dial
}

/**
 * Whether `resolvePublic` refused because the name does not resolve (a DNS outage passes) rather
 * than because it names a private address. The host says so in `code`; a host that predates the
 * codes says it in the message.
 */
const unresolved = (error: unknown): boolean => {
  if (typeof error !== "object" || error === null) return false
  if ("code" in error && typeof error.code === "string") return error.code === "unresolved"
  return "message" in error && /does not resolve/i.test(String(error.message))
}

/** The address to connect to: the first public one, or why there is none. */
export const publicAddress = async (
  dialer: Dialer,
  host: string,
  service: "imap" | "smtp",
): Promise<string> => {
  let addresses: ReadonlyArray<string>
  try {
    addresses = await dialer.net.resolvePublic(host)
  } catch (error) {
    if (unresolved(error))
      throw new ConnectError("unreachable", service, `${host} does not resolve`)
    throw new ConnectError("host_not_allowed", service, `${host} is not a public host`)
  }
  const address = addresses[0]
  if (address === undefined)
    throw new ConnectError("unreachable", service, `${host} does not resolve`)
  return address
}

const tlsOptions = (dialer: Dialer, servername: string) => ({
  servername,
  minVersion: "TLSv1.2" as const,
  rejectUnauthorized: true,
  ...(dialer.ca === undefined ? {} : { ca: [...dialer.ca] }),
})

/** IMAP response codes (RFC 5530) of a refused login that say the server, not the password, failed. */
const TRANSIENT_LOGIN = new Set(["UNAVAILABLE", "SERVERBUG", "LIMIT", "INUSE", "OVERQUOTA"])

const describe = (error: unknown): { code: string; text: string; auth: boolean } => {
  const value = (error ?? {}) as {
    code?: unknown
    message?: unknown
    authenticationFailed?: unknown
    serverResponseCode?: unknown
    responseCode?: unknown
    responseText?: unknown
    response?: unknown
  }
  const transient =
    (typeof value.serverResponseCode === "string" &&
      TRANSIENT_LOGIN.has(value.serverResponseCode.toUpperCase())) ||
    value.responseCode === 454
  const text = [value.responseText, value.response, value.message].find(
    (entry) => typeof entry === "string",
  )
  return {
    code: typeof value.code === "string" ? value.code : "",
    text: typeof text === "string" ? text.replace(/\s+/g, " ").slice(0, 200) : "",
    auth:
      !transient &&
      (value.authenticationFailed === true || value.code === "EAUTH" || value.responseCode === 535),
  }
}

/** Sorts a connection failure into what a person can act on. */
export const classify = (service: "imap" | "smtp", error: unknown): ConnectError => {
  if (error instanceof ConnectError) return error
  const { code, text, auth } = describe(error)
  if (auth)
    return new ConnectError(
      "auth_failed",
      service,
      text || "The server refused the user name or password",
    )
  if (/CERT|TLS|SSL|ALTNAME|SELF_SIGNED|STARTTLS/i.test(`${code} ${text}`)) {
    return new ConnectError("tls_failed", service, text || "A secure connection could not be made")
  }
  return new ConnectError("unreachable", service, text || "The server could not be reached")
}

/**
 * A connected, authenticated IMAP client. Connecting, the greeting, STARTTLS and signing in end
 * after `deadlineMs` together, however slowly the server answers.
 */
export const openImap = async (
  dialer: Dialer,
  endpoint: Endpoint,
  auth: MailAuth,
  options: { readonly id?: string; readonly deadlineMs?: number } = {},
): Promise<ImapFlow> => {
  const address = await publicAddress(dialer, endpoint.host, "imap")
  const socket = dialer.dial?.(address, endpoint.port) ?? { host: address, port: endpoint.port }
  const client = new ImapFlow({
    host: socket.host,
    port: socket.port,
    secure: IMAP_PORTS[endpoint.port] === "tls",
    doSTARTTLS: IMAP_PORTS[endpoint.port] === "starttls" ? true : undefined,
    servername: endpoint.host,
    tls: tlsOptions(dialer, endpoint.host),
    auth: imapAuth(auth),
    logger: false,
    clientInfo: { name: "audit mail" },
    connectionTimeout: 20_000,
    greetingTimeout: 16_000,
    socketTimeout: 5 * 60_000,
    maxLiteralSize: 64 * 1024 * 1024,
    maxResponseSize: 128 * 1024 * 1024,
    ...(options.id === undefined ? {} : { id: options.id }),
  })
  // Errors also arrive as events; without a listener they would throw from the emitter.
  client.on("error", () => {})
  const late = Promise.withResolvers<never>()
  const timer = setTimeout(
    () => late.reject(new ConnectError("unreachable", "imap", "The server answered too slowly")),
    options.deadlineMs ?? 60_000,
  )
  try {
    await Promise.race([client.connect(), late.promise])
  } catch (error) {
    client.close()
    throw error instanceof ConnectError ? error : classify("imap", error)
  } finally {
    clearTimeout(timer)
  }
  return client
}

/** Options for an SMTP connection to `endpoint`, at the address resolved now. */
const smtpOptions = async (dialer: Dialer, endpoint: Endpoint) => {
  const address = await publicAddress(dialer, endpoint.host, "smtp")
  const socket = dialer.dial?.(address, endpoint.port) ?? { host: address, port: endpoint.port }
  const implicit = SMTP_PORTS[endpoint.port] === "tls"
  return {
    host: socket.host,
    port: socket.port,
    secure: implicit,
    requireTLS: !implicit,
    ignoreTLS: false,
    name: dialer.greeting,
    tls: tlsOptions(dialer, endpoint.host),
    connectionTimeout: 20_000,
    greetingTimeout: 16_000,
    socketTimeout: 60_000,
    logger: false,
  }
}

/** An SMTP transport bound to the address resolved now. */
export const smtpTransport = async (
  dialer: Dialer,
  endpoint: Endpoint,
  auth: MailAuth,
): Promise<Mail> =>
  createTransport({ ...(await smtpOptions(dialer, endpoint)), auth: smtpAuth(auth) })

/**
 * Sends one message over a new SMTP connection and answers the recipients the server refused.
 * When `signal` aborts, the connection is destroyed at once, whatever it was doing.
 */
export const smtpSend = async (
  dialer: Dialer,
  endpoint: Endpoint,
  auth: MailAuth,
  envelope: { readonly from: string; readonly to: ReadonlyArray<string> },
  message: Readable,
  signal: AbortSignal,
): Promise<{ readonly rejected: ReadonlyArray<string> }> => {
  signal.throwIfAborted()
  const connection = new SMTPConnection(await smtpOptions(dialer, endpoint))
  const { promise, resolve, reject } = Promise.withResolvers<{ rejected: Array<string> }>()
  const fail = (error: unknown) => {
    reject(error)
    connection.close()
  }
  const abort = () => fail(new Error("The send was stopped"))
  connection.on("error", fail)
  connection.once("end", () => reject(new Error("The connection to the mail server closed")))
  signal.addEventListener("abort", abort, { once: true })
  if (signal.aborted) abort()
  connection.connect(() =>
    connection.login(smtpAuth(auth), (loginError) => {
      if (loginError) {
        fail(loginError)
        return
      }
      connection.send({ from: envelope.from, to: [...envelope.to] }, message, (error, info) => {
        if (error) {
          fail(error)
          return
        }
        resolve({ rejected: info.rejected })
        connection.quit()
      })
    }),
  )
  try {
    return await promise
  } finally {
    signal.removeEventListener("abort", abort)
  }
}

/** Signs in to both servers and lists folders: what saving an account requires. */
export const testAccount = async (
  dialer: Dialer,
  imap: Endpoint,
  smtp: Endpoint,
  auth: MailAuth,
): Promise<void> => {
  const client = await openImap(dialer, imap, auth)
  try {
    await client.list()
  } catch (error) {
    throw classify("imap", error)
  } finally {
    await client.logout().catch(() => client.close())
  }
  const transport = await smtpTransport(dialer, smtp, auth)
  try {
    await transport.verify()
  } catch (error) {
    throw classify("smtp", error)
  } finally {
    transport.close()
  }
}
