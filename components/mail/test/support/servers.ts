/**
 * Local mail and web servers for the tests, all on loopback with a test certificate for
 * `*.mail.test`: hoodiecrow-imap (a scriptable IMAP server on npm that runs under Bun) with
 * implicit TLS and with STARTTLS, smtp-server (nodemailer's) with implicit TLS and STARTTLS, and
 * an HTTPS image server. The fake DNS answers documentation addresses, and `dial` points those at
 * the loopback ports, so the component's address checks run for real.
 */
import { join } from "node:path"
import hoodiecrow, { type HoodiecrowServer } from "hoodiecrow-imap"
import { SMTPServer } from "smtp-server"
import type { Dial } from "../../src/options.ts"
import type { TestHost } from "./host.ts"

const fixtures = join(import.meta.dir, "../fixtures")
export const KEY = await Bun.file(join(fixtures, "key.pem")).text()
export const CERT = await Bun.file(join(fixtures, "cert.pem")).text()

/** The public address the fake DNS gives the mail servers and the image server. */
export const MAIL_ADDRESS = "203.0.113.10"
export const IMAGES_ADDRESS = "203.0.113.20"

export const USER = "alice@mail.test"
export const PASSWORD = "correct horse battery staple"

export const FULL_PLUGINS = [
  "IDLE",
  "CONDSTORE",
  "ENABLE",
  "MOVE",
  "UIDPLUS",
  "SPECIAL-USE",
  "NAMESPACE",
  "ID",
  "UNSELECT",
]
/** A plain IMAP4rev1 server: no CONDSTORE, MOVE or UIDPLUS. */
export const BASIC_PLUGINS = ["IDLE", "SPECIAL-USE", "ID"]

export interface RawMessage {
  readonly id: string
  readonly subject: string
  readonly from?: string
  readonly to?: string
  readonly date?: Date
  readonly inReplyTo?: string
  readonly references?: ReadonlyArray<string>
  readonly text?: string
  readonly html?: string
}

export const raw = (message: RawMessage): string => {
  const headers = [
    `From: ${message.from ?? "Bob <bob@example.org>"}`,
    `To: ${message.to ?? `Alice <${USER}>`}`,
    `Subject: ${message.subject}`,
    `Message-ID: <${message.id}>`,
    `Date: ${(message.date ?? new Date()).toUTCString()}`,
    ...(message.inReplyTo === undefined ? [] : [`In-Reply-To: <${message.inReplyTo}>`]),
    ...(message.references === undefined
      ? []
      : [`References: ${message.references.map((ref) => `<${ref}>`).join(" ")}`]),
    "MIME-Version: 1.0",
  ]
  if (message.html === undefined) {
    return [
      ...headers,
      "Content-Type: text/plain; charset=utf-8",
      "",
      message.text ?? `Body of ${message.subject}`,
    ].join("\r\n")
  }
  return [
    ...headers,
    'Content-Type: multipart/alternative; boundary="b1"',
    "",
    "--b1",
    "Content-Type: text/plain; charset=utf-8",
    "",
    message.text ?? `Body of ${message.subject}`,
    "--b1",
    "Content-Type: text/html; charset=utf-8",
    "",
    message.html,
    "--b1--",
  ].join("\r\n")
}

export interface ImapServer {
  readonly server: HoodiecrowServer
  readonly port: number
  readonly deliver: (folder: string, message: string, flags?: Array<string>) => void
  /** Closes every client connection, as a server restart or network drop would. */
  readonly dropConnections: () => void
  readonly close: () => Promise<void>
}

export const startImap = async (
  options: {
    readonly plugins?: ReadonlyArray<string>
    readonly inbox?: ReadonlyArray<{
      readonly raw: string
      readonly flags?: Array<string>
      readonly internaldate?: Date
    }>
    /** Implicit TLS (default), STARTTLS, or none at all. */
    readonly tls?: "implicit" | "starttls" | "none"
  } = {},
): Promise<ImapServer> => {
  const server = hoodiecrow({
    secureConnection: (options.tls ?? "implicit") === "implicit",
    credentials: { key: KEY, cert: CERT },
    plugins: [
      ...(options.plugins ?? FULL_PLUGINS),
      ...(options.tls === "starttls" ? ["STARTTLS", "LOGINDISABLED"] : []),
    ],
    users: { [USER]: { password: PASSWORD } },
    storage: {
      INBOX: {
        messages: (options.inbox ?? []).map((message) => ({
          raw: message.raw,
          flags: message.flags ?? [],
          ...(message.internaldate === undefined ? {} : { internaldate: message.internaldate }),
        })),
      },
      "": {
        separator: "/",
        folders: {
          Sent: { "special-use": "\\Sent" },
          Drafts: { "special-use": "\\Drafts" },
          Trash: { "special-use": "\\Trash" },
          Junk: { "special-use": "\\Junk" },
          Archive: { "special-use": "\\Archive" },
          Projects: {},
        },
      },
    },
  })
  const { promise, resolve } = Promise.withResolvers<void>()
  server.listen(0, "127.0.0.1", resolve)
  await promise
  const address = server.server.address()
  const port = typeof address === "object" && address !== null ? address.port : 0
  return {
    server,
    port,
    deliver: (folder, message, flags = []) =>
      void server.appendMessage(folder, flags, new Date(), message),
    dropConnections: () => {
      for (const connection of server.connections) connection.socket.destroy()
    },
    close: async () => {
      const { promise: closed, resolve: done } = Promise.withResolvers<void>()
      for (const connection of server.connections) connection.socket.destroy()
      server.close(() => done())
      await Promise.race([closed, Bun.sleep(500)])
    },
  }
}

export interface SmtpMessage {
  readonly from: string
  readonly to: ReadonlyArray<string>
  readonly raw: string
}

export interface SmtpServerHandle {
  readonly port: number
  readonly received: Array<SmtpMessage>
  /** Answers the next N messages with a temporary failure. */
  failNext: number
  /** Takes the next N messages, then drops the connection instead of answering. */
  dropNext: number
  /** Takes the next N messages and never answers, keeping the connection open. */
  hangNext: number
  /** Recipients refused at RCPT TO. */
  readonly refuse: Set<string>
  /** Called with each message taken, before it is answered (a provider filing it in Sent). */
  onReceived: ((message: SmtpMessage) => void) | null
  readonly close: () => Promise<void>
}

export const startSmtp = async (secure: boolean): Promise<SmtpServerHandle> => {
  const handle: {
    received: Array<SmtpMessage>
    failNext: number
    dropNext: number
    hangNext: number
    refuse: Set<string>
    onReceived: ((message: SmtpMessage) => void) | null
  } = { received: [], failNext: 0, dropNext: 0, hangNext: 0, refuse: new Set(), onReceived: null }
  const server = new SMTPServer({
    secure,
    key: KEY,
    cert: CERT,
    authMethods: ["PLAIN", "LOGIN"],
    logger: false,
    onAuth: (auth, _session, callback) =>
      auth.username === USER && auth.password === PASSWORD
        ? callback(null, { user: USER })
        : callback(Object.assign(new Error("Invalid credentials"), { responseCode: 535 })),
    onRcptTo: (address, _session, callback) =>
      handle.refuse.has(address.address)
        ? callback(Object.assign(new Error("No such user"), { responseCode: 550 }))
        : callback(),
    onData: (stream, session, callback) => {
      const chunks: Array<Buffer> = []
      stream.on("data", (chunk: Buffer) => chunks.push(chunk))
      stream.on("end", () => {
        if (handle.failNext > 0) {
          handle.failNext--
          callback(Object.assign(new Error("Try again later"), { responseCode: 451 }))
          return
        }
        const message = {
          from: session.envelope.mailFrom === false ? "" : session.envelope.mailFrom.address,
          to: session.envelope.rcptTo.map((entry) => entry.address),
          raw: Buffer.concat(chunks).toString("utf8"),
        }
        handle.received.push(message)
        handle.onReceived?.(message)
        if (handle.hangNext > 0) {
          handle.hangNext--
          return
        }
        if (handle.dropNext > 0) {
          // The message arrived; the answer never leaves.
          handle.dropNext--
          // smtp-server keeps each connection's socket in a private field.
          const open = Reflect.get(server, "connections") as Set<object>
          for (const connection of open) {
            ;(Reflect.get(connection, "_socket") as { destroy(): void }).destroy()
          }
          return
        }
        callback()
      })
    },
  })
  server.on("error", () => {})
  const { promise, resolve } = Promise.withResolvers<void>()
  server.listen(0, "127.0.0.1", resolve)
  await promise
  const address = (
    server as unknown as { server: { address(): { port: number } } }
  ).server.address()
  return Object.assign(handle, {
    port: address.port,
    close: async () => {
      const { promise: closed, resolve: done } = Promise.withResolvers<void>()
      server.close(() => done())
      await Promise.race([closed, Bun.sleep(500)])
    },
  })
}

export interface MailServers {
  readonly imap: ImapServer
  readonly smtp: SmtpServerHandle
  readonly submission: SmtpServerHandle
  readonly dial: Dial
  readonly close: () => Promise<void>
}

/** IMAP on 993, SMTP on 465 and 587, at `MAIL_ADDRESS` as `imap.mail.test` and `smtp.mail.test`. */
export const startMailServers = async (host: TestHost, imap: ImapServer): Promise<MailServers> => {
  const smtp = await startSmtp(true)
  const submission = await startSmtp(false)
  host.dns.set("imap.mail.test", [MAIL_ADDRESS])
  host.dns.set("smtp.mail.test", [MAIL_ADDRESS])
  const ports: Record<number, number> = {
    993: imap.port,
    143: imap.port,
    465: smtp.port,
    587: submission.port,
  }
  return {
    imap,
    smtp,
    submission,
    dial: (address, port) =>
      address === MAIL_ADDRESS && ports[port] !== undefined
        ? { host: "127.0.0.1", port: ports[port] }
        : { host: address, port },
    close: async () => {
      await imap.close()
      await smtp.close()
      await submission.close()
    },
  }
}

/** Polls `check` until it holds or `ms` pass. */
export const eventually = async (
  check: () => Promise<boolean> | boolean,
  ms = 5000,
): Promise<void> => {
  const end = Date.now() + ms
  while (!(await check())) {
    if (Date.now() > end) throw new Error("Condition not met in time")
    await Bun.sleep(25)
  }
}
