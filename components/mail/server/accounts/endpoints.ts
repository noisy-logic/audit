/**
 * Where an account connects. TLS is required: IMAP on 993 (TLS) or 143 (STARTTLS, required), SMTP
 * on 465 (TLS) or 587 (STARTTLS, required). No other port and no plain connection.
 */
import { Invalid } from "../http/validate.ts"

export type Security = "tls" | "starttls"

export interface Endpoint {
  readonly host: string
  readonly port: number
}

export const IMAP_PORTS: Readonly<Record<number, Security>> = { 993: "tls", 143: "starttls" }
export const SMTP_PORTS: Readonly<Record<number, Security>> = { 465: "tls", 587: "starttls" }

const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/

/** A host name a person typed, lowercased without a trailing dot; IP literals are refused. */
export const hostName = (value: unknown, field: string): string => {
  if (typeof value !== "string") throw new Invalid(field, "must be a host name")
  const host = value.trim().toLowerCase().replace(/\.$/, "")
  if (
    host.length > 253 ||
    !host.includes(".") ||
    !host.split(".").every((label) => LABEL.test(label))
  ) {
    throw new Invalid(field, "must be a host name such as imap.example.com")
  }
  if (/^[\d.]+$/.test(host)) throw new Invalid(field, "must be a host name, not an address")
  return host
}

export const endpoint =
  (ports: Readonly<Record<number, Security>>) =>
  (value: unknown, field: string): Endpoint => {
    if (typeof value !== "object" || value === null) throw new Invalid(field, "must be an object")
    const { host, port, ...rest } = value as Record<string, unknown>
    const extra = Object.keys(rest)[0]
    if (extra !== undefined) throw new Invalid(`${field}.${extra}`, "is not expected")
    if (typeof port !== "number" || ports[port] === undefined) {
      throw new Invalid(`${field}.port`, `must be one of ${Object.keys(ports).join(", ")}`)
    }
    return { host: hostName(host, `${field}.host`), port }
  }

export const imapEndpoint = endpoint(IMAP_PORTS)
export const smtpEndpoint = endpoint(SMTP_PORTS)
