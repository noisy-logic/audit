/**
 * Limits, timings and the few seams tests need. Production uses the defaults; tests shorten the
 * timings, add their own certificate authority and map the standard mail ports to local ones.
 */
import type { ComponentNet } from "@audit/component-sdk/server"
import type { Discovery } from "./accounts/discovery.ts"

export interface MailLimits {
  /** Accounts one person may connect. */
  readonly accountsPerUser: number
  /** Messages fetched per folder on the first sync, newest first; older ones load on demand. */
  readonly initialMessages: number
  /** Messages fetched per request for older mail. */
  readonly olderBatch: number
  /** Messages per fetch and per database transaction while syncing. */
  readonly syncChunk: number
  /** Messages up to this size have their body fetched while syncing; larger ones when opened. */
  readonly syncBodyBytes: number
  /** Largest message whose body is fetched at all. */
  readonly messageBytes: number
  /** Stored text and HTML of one message, in characters. */
  readonly storedBodyChars: number
  /** Concurrent IMAP operations (syncs, actions, downloads) across all accounts. */
  readonly concurrentOperations: number
  /** Concurrent IMAP operations for one person, across their accounts. */
  readonly operationsPerUser: number
  /** Remote image size, in bytes. */
  readonly imageBytes: number
  /** Remote image fetch time, in milliseconds. */
  readonly imageTimeoutMs: number
  /** Total size of a draft's own attachments, in bytes. */
  readonly draftAttachmentBytes: number
  /** Recipients of one message (To, Cc and Bcc together). */
  readonly recipients: number
  /** Attempts to send one message before it is marked failed. */
  readonly sendAttempts: number
}

export interface MailTimings {
  /** How long a sent message waits in the outbox so it can be undone. */
  readonly undoMs: number
  /** First reconnect delay after a dropped connection; doubles up to `reconnectMaxMs`. */
  readonly reconnectInitialMs: number
  readonly reconnectMaxMs: number
  /** Quiet time after an IDLE notification before the inbox is synced. */
  readonly idleDebounceMs: number
  /** Cron (UTC) of the safety-net sync of every account. */
  readonly syncCron: string
  /** Lifetime of signed image URLs, in seconds. */
  readonly imageUrlSeconds: number
  /**
   * How long a send attempt holds its draft before another attempt may take over: longer than
   * the send job's time limit plus the host's grace after it.
   */
  readonly sendLeaseMs: number
  /** Longest an SMTP conversation may last before its connection is destroyed. */
  readonly sendDeadlineMs: number
  /** Longest opening an IMAP connection, or going back to the inbox, may take. */
  readonly connectMs: number
  /** Longest an IMAP operation may run before its connection is closed. */
  readonly operationMs: number
  /** Longest a request waits for its account's connection before answering busy. */
  readonly requestWaitMs: number
  /** First delay before sending again after a temporary failure; doubles up to 10 minutes. */
  readonly sendRetryMs: number
  /** A download nobody reads from for this long is ended. */
  readonly streamIdleMs: number
  /** Refused accounts (password, certificate, host) are tried again after this long. */
  readonly refusedRetryMs: number
}

/** Maps an address and port to the socket actually opened. */
export type Dial = (
  address: string,
  port: number,
) => { readonly host: string; readonly port: number }

export interface MailOptions {
  readonly limits?: Partial<MailLimits>
  readonly timings?: Partial<MailTimings>
  /** Extra trust anchors (PEM). Replaces the system store, so only tests set it. */
  readonly ca?: ReadonlyArray<string>
  /**
   * Where a connection to a checked public address and standard port really goes. Tests point the
   * documentation addresses their fake DNS returns at local servers.
   */
  readonly dial?: Dial
  /**
   * Replaces `host.net`, for tests against the real server, whose `resolvePublic` refuses the
   * loopback test servers. Only `createMailServer` takes it; the package entry never passes it.
   */
  readonly net?: ComponentNet
  /** DNS lookups for provider discovery. */
  readonly discovery?: Discovery
  /** Whether IMAP sessions start (and IDLE) when the component activates. */
  readonly startSessions?: boolean
}

export const DEFAULT_LIMITS: MailLimits = {
  accountsPerUser: 10,
  initialMessages: 300,
  olderBatch: 200,
  syncChunk: 25,
  syncBodyBytes: 1024 * 1024,
  messageBytes: 40 * 1024 * 1024,
  storedBodyChars: 512 * 1024,
  concurrentOperations: 8,
  operationsPerUser: 3,
  imageBytes: 5 * 1024 * 1024,
  imageTimeoutMs: 10_000,
  draftAttachmentBytes: 25 * 1024 * 1024,
  recipients: 100,
  sendAttempts: 5,
}

export const DEFAULT_TIMINGS: MailTimings = {
  undoMs: 10_000,
  reconnectInitialMs: 1_000,
  reconnectMaxMs: 5 * 60_000,
  idleDebounceMs: 500,
  syncCron: "*/5 * * * *",
  imageUrlSeconds: 24 * 60 * 60,
  sendLeaseMs: 7 * 60_000,
  sendDeadlineMs: 90_000,
  connectMs: 60_000,
  operationMs: 5 * 60_000,
  requestWaitMs: 20_000,
  sendRetryMs: 30_000,
  streamIdleMs: 60_000,
  refusedRetryMs: 6 * 60 * 60_000,
}
