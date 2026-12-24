/** What the component's routes answer, as the pages read it. */

export interface Mailbox {
  readonly name?: string
  readonly address: string
}

export type AccountState = "ok" | "auth_failed" | "unreachable" | "tls_failed" | "host_not_allowed"

export interface Endpoint {
  readonly host: string
  readonly port: number
}

export interface Account {
  readonly id: string
  readonly email: string
  readonly displayName: string
  readonly username: string
  readonly imap: Endpoint & { readonly security: "tls" | "starttls" }
  readonly smtp: Endpoint & { readonly security: "tls" | "starttls" }
  readonly sentCopy: "append" | "provider"
  readonly state: AccountState
  readonly lastError: string | null
  readonly lastSyncAt: string | null
  readonly createdAt: string
  /** `false`: the server only marks deleted messages; `null`: not known yet. */
  readonly deletesPermanently: boolean | null
  /** Added under new messages and replies, after "-- ". */
  readonly signature: string
  /** "always": remote images load for every sender, through the server. */
  readonly remoteImages: "ask" | "always"
}

export type FolderRole =
  | "inbox"
  | "sent"
  | "drafts"
  | "trash"
  | "junk"
  | "archive"
  | "all"
  | "flagged"

export interface Folder {
  readonly id: string
  readonly accountId: string
  readonly path: string
  readonly name: string
  readonly role: FolderRole | null
  readonly selectable: boolean
  readonly total: number
  readonly unread: number
  readonly historyComplete: boolean
}

export interface MessageSummary {
  readonly id: string
  readonly accountId: string
  readonly folderId: string
  readonly threadId: string
  readonly subject: string
  readonly from: Mailbox
  readonly to: ReadonlyArray<Mailbox>
  readonly cc: ReadonlyArray<Mailbox>
  readonly date: string
  readonly receivedAt: string
  readonly seen: boolean
  readonly flagged: boolean
  readonly answered: boolean
  readonly hasAttachments: boolean
  readonly snippet: string
  readonly size: number
}

export interface ThreadSummary {
  readonly threadId: string
  readonly accountId: string
  readonly folderId: string
  readonly subject: string
  readonly latest: MessageSummary
  readonly messageCount: number
  readonly unreadCount: number
  readonly flagged: boolean
  readonly participants: ReadonlyArray<Mailbox>
}

export interface Attachment {
  readonly id: string
  readonly filename: string
  readonly mimeType: string
  readonly size: number
  readonly inline: boolean
}

export interface Message extends MessageSummary {
  readonly bcc: ReadonlyArray<Mailbox>
  readonly replyTo: ReadonlyArray<Mailbox>
  readonly attachments: ReadonlyArray<Attachment>
  readonly bodyAvailable: boolean
  /** The sanitised document, or null when there is no body to show. The page only checks it for
   * null: it shows the body through the document route. */
  readonly document: string | null
  readonly remoteImages: number
  readonly blockedImages: number
  readonly imagesAllowed: boolean
  readonly sender: {
    readonly address: string
    /** DKIM or DMARC passed for the From domain, so "always for this sender" can apply. */
    readonly verified: boolean
    readonly imagesAlways: boolean
  }
}

export interface Thread {
  readonly threadId: string
  readonly accountId: string
  readonly messages: ReadonlyArray<MessageSummary>
}

export type DraftState = "draft" | "queued" | "sending" | "sent" | "failed" | "unknown"

export type ComposeMode = "reply" | "reply_all" | "forward"

export interface DraftAttachment {
  readonly id: string
  readonly filename: string
  readonly mimeType: string
  readonly size: number
}

export interface Draft {
  readonly id: string
  readonly accountId: string
  readonly state: DraftState
  readonly to: ReadonlyArray<Mailbox>
  readonly cc: ReadonlyArray<Mailbox>
  readonly bcc: ReadonlyArray<Mailbox>
  readonly subject: string
  readonly text: string
  readonly mode: ComposeMode | null
  readonly sourceMessageId: string | null
  readonly attachments: ReadonlyArray<DraftAttachment>
  readonly sendAt: string | null
  readonly sentAt: string | null
  readonly rejected: ReadonlyArray<string>
  readonly lastError: string | null
  readonly createdAt: string
  readonly updatedAt: string
}

export type PasswordPolicy = "password" | "app-password" | "oauth-only"

export interface Discovery {
  readonly source: "preset" | "mx" | "srv"
  readonly settings: {
    readonly id: string
    readonly name: string
    readonly imap: Endpoint
    readonly smtp: Endpoint
    readonly sentCopy: "append" | "provider"
    readonly passwords: PasswordPolicy
  }
}

export type MessageAction =
  | "read"
  | "unread"
  | "star"
  | "unstar"
  | "archive"
  | "move"
  | "delete"
  | "spam"
  | "not_spam"

export interface Page<T> {
  readonly items: ReadonlyArray<T>
  readonly nextCursor: string | null
}
