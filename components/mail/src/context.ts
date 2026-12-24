/** What every route and job of the component shares. */
import type { ServerHost } from "@audit/component-sdk/server"
import type { Dialer } from "./accounts/connect.ts"
import type { Discovery } from "./accounts/discovery.ts"
import type { OutboxDeps } from "./compose/outbox.ts"
import type { ProxyOptions } from "./media/proxy.ts"
import type { MailLimits, MailTimings } from "./options.ts"
import type { Sessions } from "./sync/session.ts"
import type { SyncDeps } from "./sync/sync.ts"

export interface MailContext {
  readonly host: ServerHost
  readonly limits: MailLimits
  readonly timings: MailTimings
  readonly dialer: Dialer
  readonly discovery: Discovery
  readonly sessions: Sessions
  readonly sync: SyncDeps
  readonly outbox: OutboxDeps
  readonly proxy: ProxyOptions
  /** `<app>/hooks/<id>/`: every image URL in a message document starts with it. */
  readonly imageOrigin: string
  readonly signingKey: Buffer
  /** Ids only: the page refetches what changed. */
  readonly publish: {
    readonly accounts: (userId: string, accountId: string) => Promise<void>
    /** `refused`: the server refused the person's action and its local side was undone. */
    readonly folders: (
      userId: string,
      accountId: string,
      folderIds: ReadonlyArray<string>,
      refused?: { readonly action: string; readonly messageIds: ReadonlyArray<string> },
    ) => Promise<void>
    readonly drafts: (userId: string, accountId: string, draftId: string) => Promise<void>
  }
}
