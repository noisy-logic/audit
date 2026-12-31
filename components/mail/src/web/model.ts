/**
 * The page's model: list rows and their heights, folders, the outbox order, accounts, keyboard
 * shortcuts and search operators, and failures in plain words.
 */
import type { MenuEntry } from "@audit/kit/menu"
import { ApiError, type ListRow, request, rowOfThread } from "./api.ts"
import type { MailHost } from "./host.ts"
import type { TextKey, Translate } from "./i18n.ts"
import type { Discovery, Draft, DraftState, Folder, FolderRole, Thread } from "./types.ts"

/** What the reading pane shows: a conversation (scrolled to `focusId`) or a single message. */
export interface Opened {
  readonly kind: "thread" | "message"
  readonly id: string
  readonly focusId: string | null
}

/** What the list shows. */
export type MailView =
  | { readonly kind: "inboxes" }
  | { readonly kind: "folder"; readonly accountId: string; readonly folderId: string }
  | { readonly kind: "outbox" }

/** Height of a list row by density, in pixels, for the virtual list. */
export const ROW_HEIGHTS = { comfortable: 76, compact: 48 } as const

/** Targets where the page's single-key shortcuts do nothing: typing, dialogs, menus, lists. */
export const EDITABLE_TARGET =
  "input, textarea, select, [contenteditable=''], [contenteditable='true'], [role='dialog'], [role='menu'], [role='listbox']"

/** A conversation opened by link, as a list row, so the toolbar can act on it. */
export const rowFromThread = (thread: Thread, focusId: string | null): ListRow | null => {
  const latest = thread.messages.find((message) => message.id === focusId) ?? thread.messages.at(-1)
  if (latest === undefined) return null
  return rowOfThread({
    threadId: thread.threadId,
    accountId: thread.accountId,
    folderId: latest.folderId,
    subject: latest.subject,
    latest,
    messageCount: thread.messages.filter((message) => message.folderId === latest.folderId).length,
    unreadCount: thread.messages.filter((message) => !message.seen).length,
    flagged: thread.messages.some((message) => message.flagged),
    participants: [],
  })
}

/** A folder's name in the reader's language when it has a role. */
export const folderName = (folder: Folder, t: Translate): string =>
  folder.role === null ? folder.name : t(`role_${folder.role}` satisfies TextKey)

/** Where a folder with a role stands; the person's own folders follow, in their path's order. */
const ROLE_ORDER: Readonly<Record<FolderRole, number>> = {
  inbox: 0,
  drafts: 1,
  sent: 2,
  archive: 3,
  junk: 4,
  trash: 5,
  all: 6,
  flagged: 7,
}

const OWN_FOLDERS = 8

/** The character between a folder's parent's path and its name, if it has a parent. */
const separatorOf = (folder: Folder): string | undefined =>
  folder.path[folder.path.length - folder.name.length - 1]

/**
 * An account's folders as the folder column lists them: Inbox, Drafts, Sent, Archive, Spam,
 * Trash (then a server's All mail and Starred), then the person's own; a subfolder follows its
 * parent, under Inbox too. Folders that hold no mail are left out.
 */
export const folderOrder = (folders: ReadonlyArray<Folder>): ReadonlyArray<Folder> => {
  const withRole = folders.filter((folder) => folder.role !== null)
  const rank = (folder: Folder): number => {
    if (folder.role !== null) return ROLE_ORDER[folder.role]
    const separator = separatorOf(folder)
    const parent = withRole.find(
      (role) => folder.path.startsWith(role.path) && folder.path[role.path.length] === separator,
    )
    return parent?.role === null || parent?.role === undefined
      ? OWN_FOLDERS
      : ROLE_ORDER[parent.role]
  }
  return folders
    .filter((folder) => folder.selectable)
    .map((folder) => ({ folder, rank: rank(folder) }))
    .toSorted(
      (a, b) =>
        a.rank - b.rank ||
        (a.folder.path < b.folder.path ? -1 : a.folder.path > b.folder.path ? 1 : 0),
    )
    .map((entry) => entry.folder)
}

/** The folders a message can move to, as menu entries, in the folder column's order. */
export const moveEntries = (
  folders: ReadonlyArray<Folder>,
  from: string,
  t: Translate,
  run: (folderId: string) => void,
): ReadonlyArray<MenuEntry> =>
  folderOrder(folders)
    .filter((folder) => folder.id !== from)
    .map((folder) => ({ label: folderName(folder, t), onSelect: () => run(folder.id) }))

/** How deep a folder sits under others, from its path and name (at most 4). */
export const folderDepth = (folder: Folder): number => {
  const separator = separatorOf(folder)
  return separator === undefined ? 0 : Math.min(4, folder.path.split(separator).length - 1)
}

const DRAFT_ORDER: Readonly<Record<DraftState, number>> = {
  unknown: 0,
  failed: 1,
  queued: 2,
  sending: 3,
  draft: 4,
  sent: 5,
}

/**
 * Drafts and the outbox: what needs attention first (unknown fate, failed), then what waits, the
 * latest change first within a state.
 */
export const outboxOrder = (drafts: ReadonlyArray<Draft>): ReadonlyArray<Draft> =>
  drafts.toSorted(
    (a, b) => DRAFT_ORDER[a.state] - DRAFT_ORDER[b.state] || b.updatedAt.localeCompare(a.updatedAt),
  )

/** A plain sentence for a failed request. */
export const errorText = (error: unknown, t: Translate): string => {
  if (error instanceof ApiError) {
    if (error.code === "network") return t("offline")
    if (error.status === 404) return t("notFound")
    if (error.message !== "") return error.message
  }
  return t("serverError")
}

export const IMAP_PORTS = [
  { value: "993", label: "993 (TLS)" },
  { value: "143", label: "143 (STARTTLS)" },
]
export const SMTP_PORTS = [
  { value: "465", label: "465 (TLS)" },
  { value: "587", label: "587 (STARTTLS)" },
]

/** Where a provider explains its app passwords, by provider id. */
export const APP_PASSWORD_HELP: Readonly<Record<string, string>> = {
  gmail: "https://support.google.com/accounts/answer/185833",
}

/** The settings found for an address (from the provider list or DNS); `null` when none were. */
export const discoveryQuery = (host: MailHost, email: string) => ({
  queryKey: ["mail", "discovery", email] as const,
  queryFn: async () =>
    (
      await request<{ result: Discovery | null }>(
        host,
        `/discovery?email=${encodeURIComponent(email)}`,
      )
    ).result,
  enabled: email !== "",
  staleTime: Number.POSITIVE_INFINITY,
})

/**
 * A server name the API refused (its `imap.host` or `smtp.host`), as the words under that field:
 * the server's own message is for developers.
 */
export const serverFieldError = (
  error: unknown,
  t: Translate,
  servers: { readonly imap: string; readonly smtp: string },
): { readonly key: "imap" | "smtp"; readonly message: string } | undefined => {
  if (!(error instanceof ApiError)) return undefined
  const key = error.field === "imap.host" ? "imap" : error.field === "smtp.host" ? "smtp" : null
  if (key === null) return undefined
  const example = `${key}.example.com`
  return {
    key,
    message: /^[\d.:]+$/.test(servers[key].trim())
      ? t("hostIsAddress", { example })
      : t("hostInvalid", { example }),
  }
}

/** A refused connection test in plain words: what failed and what to do. */
export const connectErrorText = (
  error: unknown,
  t: Translate,
  servers: { readonly imap: string; readonly smtp: string },
  provider: Discovery | null,
): string => {
  if (!(error instanceof ApiError)) return t("serverError")
  const [service, ...rest] = error.code.split("_")
  const code = rest.join("_")
  const host = service === "smtp" ? servers.smtp : servers.imap
  if ((service === "imap" || service === "smtp") && code !== "") {
    switch (code) {
      case "auth_failed":
        return provider?.settings.passwords === "app-password"
          ? t("authFailedAppPassword", { provider: provider.settings.name })
          : t("authFailed")
      case "unreachable":
        return t("unreachable", { host })
      case "tls_failed":
        return t("tlsFailed", { host })
      case "host_not_allowed":
        return t("hostNotAllowed", { host })
    }
  }
  switch (error.code) {
    case "network":
      return t("offline")
    case "exists":
      return t("accountExists")
    case "too_many_accounts":
      return t("tooManyAccounts")
    case "settings_required":
      return t("settingsRequired")
    case "password_required":
      return t("passwordRequired")
    case "busy":
      return t("busy")
  }
  return error.message === "" ? t("serverError") : error.message
}

/** The keyboard shortcuts, as the help lists them. */
export const SHORTCUTS: ReadonlyArray<readonly [string, TextKey]> = [
  ["j", "keyNext"],
  ["k", "keyPrevious"],
  ["o", "keyOpen"],
  ["e", "archive"],
  ["#", "delete"],
  ["r", "reply"],
  ["a", "replyAll"],
  ["f", "forward"],
  ["c", "compose"],
  ["s", "keyStar"],
  ["u", "keyUnread"],
  ["x", "keySelect"],
  ["/", "keySearch"],
  ["?", "keyHelp"],
  ["Esc", "keyClose"],
]

/** The search operators, as the help lists them. */
export const OPERATORS: ReadonlyArray<readonly [string, TextKey]> = [
  ["from:ana", "opFrom"],
  ["to:ana", "opTo"],
  ["subject:invoice", "opSubject"],
  ["has:attachment", "opAttachment"],
  ["is:unread", "opUnread"],
  ["is:starred", "opStarred"],
  ["in:sent", "opIn"],
  ["after:2026-01-31", "opAfter"],
  ["before:2026-12-01", "opBefore"],
  ['"exact words"', "opPhrase"],
]
