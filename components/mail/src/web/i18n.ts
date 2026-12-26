/**
 * Mail's texts in English, Spanish (`i18n-es.ts`) and Brazilian Portuguese (`i18n-pt.ts`), in the
 * reader's language (`host.locale`, English otherwise). `{name}` marks a value; texts with a count
 * have a `one` and an `other` form.
 */
import { useHost } from "@audit/component-sdk/web"
import { use, useMemo } from "react"

interface Plural {
  readonly one: string
  readonly other: string
}

type Entry = string | Plural

const en = {
  // Folders and roles
  mail: "Mail",
  folders: "Folders",
  allInboxes: "All inboxes",
  outbox: "Drafts and outbox",
  role_inbox: "Inbox",
  role_sent: "Sent",
  role_drafts: "Drafts",
  role_trash: "Trash",
  role_junk: "Spam",
  role_archive: "Archive",
  role_all: "All mail",
  role_flagged: "Starred",
  unreadCount: { one: "{count} unread", other: "{count} unread" },
  needAttention: { one: "{count} needs attention", other: "{count} need attention" },
  foldersFailed: "Folders could not load.",
  accounts: "Accounts",
  shortcuts: "Keyboard shortcuts",
  compose: "Compose",
  syncAccount: "Check {email} for new mail",
  syncStarted: "Checking for new mail",
  syncFailed: "Could not check for new mail. Try again in a moment.",
  syncedAgo: "Checked {when}",
  firstSync: "Fetching your mail for the first time…",
  fixAccount: "Fix it in Accounts.",
  // Account states
  state_ok: "Connected.",
  state_auth_failed: "The server refused the password.",
  state_unreachable: "The server cannot be reached.",
  state_tls_failed: "The secure connection failed.",
  state_host_not_allowed: "The server's address is not allowed.",
  stateShort_ok: "Connected",
  stateShort_auth_failed: "Password refused",
  stateShort_unreachable: "Unreachable",
  stateShort_tls_failed: "Certificate problem",
  stateShort_host_not_allowed: "Address not allowed",
  stateHelp_ok: "",
  stateHelp_auth_failed:
    "Enter the password again under Change servers. Gmail, Yahoo, iCloud and others need an app password. Mail tries again every few hours until then.",
  stateHelp_unreachable:
    "Mail keeps trying on its own. If this lasts, check the server names and ports under Change servers.",
  stateHelp_tls_failed:
    "The server's certificate did not match its name or was not trusted. Check the server name; Mail does not connect without a valid certificate.",
  stateHelp_host_not_allowed:
    "The server name points to a private or local network address, which Mail does not connect to. Use the provider's public server name.",
  stateOk: "Connected",
  serverSaid: "The server said: {message}",
  // List
  searchMail: "Search mail",
  searchPlaceholder: "Search, or try from: has:attachment",
  searchResults: "Search results",
  viewOptions: "View options",
  listShows: "List shows",
  conversations: "Conversations",
  messages: "Messages",
  density: "Density",
  comfortable: "Comfortable",
  compact: "Compact",
  readingPane: "Reading pane",
  paneRight: "Beside the list",
  paneOff: "Off (open in place)",
  selectAll: "Select all",
  selectRow: "Select message from {name}: {subject}",
  selectedCount: { one: "{count} selected", other: "{count} selected" },
  selectionActions: "Actions on selected messages",
  noSubject: "(no subject)",
  noRecipients: "no recipients",
  toNames: "To {names}",
  messagesInThread: { one: "{count} message", other: "{count} messages" },
  hasAttachments: "Has attachments",
  unread: "Unread",
  starred: "Starred",
  loadingMore: "Loading more…",
  loadOlder: "Load older mail from the server",
  loadingOlder: "Loading older mail…",
  olderFailed: "Older mail could not be loaded. Try again in a moment.",
  newAbove: { one: "{count} new message", other: "{count} new messages" },
  listFailed: "Messages could not load.",
  emptyFolder: "Nothing here",
  emptyFolderBody: "New mail shows up here as it arrives.",
  noResults: "No messages match",
  noResultsBody: "Check the spelling, or search with fewer words or other operators.",
  // Reader
  readingPaneLabel: "Message",
  nothingOpen: "No message open",
  nothingOpenBody: "Choose a message in the list, or press j and o.",
  conversation: "Messages in this conversation",
  messageActions: "Message actions",
  backToList: "Back to the list",
  archive: "Archive",
  delete: "Delete",
  spam: "Report spam",
  notSpam: "Not spam",
  moveTo: "Move to…",
  markRead: "Mark as read",
  markUnread: "Mark as unread",
  star: "Star",
  reply: "Reply",
  replyAll: "Reply all",
  forward: "Forward",
  moreReplies: "More reply options",
  moreActions: "More actions",
  unstar: "Remove star",
  details: "Show details",
  from: "From",
  to: "To",
  cc: "Cc",
  bcc: "Bcc",
  replyTo: "Reply to",
  date: "Date the sender gave",
  received: "Received",
  subject: "Subject",
  loadingMessage: "Loading the message…",
  messageFailed: "The message could not load.",
  messageBody: "Message text",
  noBody: "No text to show",
  noBodyEmpty: "This message has no text.",
  noBodyWhy:
    "The message is too large to show here, or it is no longer on the server. Its attachments may still download.",
  imagesBlocked: "Pictures from the internet are hidden",
  imagesBlockedWhy:
    "Loading them can tell the sender that you opened the message. They load through the workspace's server, never from your browser.",
  loadImages: "Load pictures",
  imagesAlways: "Always for {address}",
  imagesAlwaysSaved: "Pictures from {address} will load from now on.",
  imagesAlwaysFailed: "That could not be saved. Pictures stay hidden for this sender.",
  showQuoted: "Show quoted text",
  hideQuoted: "Hide quoted text",
  originalColours: "Original colours",
  linkMisleading: "Careful: this link opens {href}, not the address it shows",
  attachments: "Attachments",
  attachmentCount: { one: "{count} attachment", other: "{count} attachments" },
  untitledFile: "Untitled file",
  previewFile: "Preview {name}",
  downloadFile: "Download {name}",
  // Actions
  undo: "Undo",
  undone: "Moved back.",
  undoFailed: "It could not be moved back. Find it in its new folder.",
  actionOffline: "The server could not be reached, so nothing changed. Try again.",
  actionRefused: "That did not work, so nothing changed. {reason}",
  markedOnly: {
    one: "Your mail server only marked {count} message as deleted; it removes it later.",
    other: "Your mail server only marked {count} messages as deleted; it removes them later.",
  },
  done_read: { one: "Marked as read.", other: "{count} marked as read." },
  done_unread: { one: "Marked as unread.", other: "{count} marked as unread." },
  done_star: { one: "Starred.", other: "{count} starred." },
  done_unstar: { one: "Star removed.", other: "Stars removed from {count}." },
  done_archive: { one: "Archived.", other: "{count} archived." },
  done_move: { one: "Moved.", other: "{count} moved." },
  done_delete: { one: "Deleted.", other: "{count} deleted." },
  done_spam: { one: "Reported as spam.", other: "{count} reported as spam." },
  done_not_spam: { one: "Moved to the inbox.", other: "{count} moved to the inbox." },
  refused_read: {
    one: "Your mail server refused to mark a message as read. It is shown as the server has it.",
    other:
      "Your mail server refused to mark {count} messages as read. They are shown as the server has them.",
  },
  refused_unread: {
    one: "Your mail server refused to mark a message as unread. It is shown as the server has it.",
    other:
      "Your mail server refused to mark {count} messages as unread. They are shown as the server has them.",
  },
  refused_star: {
    one: "Your mail server refused to star a message. The star was taken off again.",
    other: "Your mail server refused to star {count} messages. The stars were taken off again.",
  },
  refused_unstar: {
    one: "Your mail server refused to remove a star. The message is starred again.",
    other: "Your mail server refused to remove {count} stars. They are starred again.",
  },
  refused_archive: {
    one: "Your mail server refused to archive a message. It is back where it was.",
    other: "Your mail server refused to archive {count} messages. They are back where they were.",
  },
  refused_move: {
    one: "Your mail server refused to move a message. It is back where it was.",
    other: "Your mail server refused to move {count} messages. They are back where they were.",
  },
  refused_delete: {
    one: "Your mail server refused to delete a message. It is back where it was.",
    other: "Your mail server refused to delete {count} messages. They are back where they were.",
  },
  refused_spam: {
    one: "Your mail server refused to move a message to spam. It is back where it was.",
    other:
      "Your mail server refused to move {count} messages to spam. They are back where they were.",
  },
  refused_not_spam: {
    one: "Your mail server refused to move a message to the inbox. It is back in spam.",
    other: "Your mail server refused to move {count} messages to the inbox. They are back in spam.",
  },
  // Composer
  newMessage: "New message",
  composerWindow: "New message window",
  composeFailed: "The message could not be started. Try again.",
  minimise: "Minimise",
  restore: "Restore",
  openFull: "Open as a page",
  closeComposer: "Close (the draft is kept)",
  recipientsAndSubject: "Recipients and subject",
  recipientsOf: "{field} recipients",
  removeRecipient: "Remove {name}",
  suggestions: "Suggestions",
  addCcBcc: "Cc and Bcc",
  messageText: "Message",
  saving: "Saving…",
  saved: "Saved",
  unsaved: "Not saved yet",
  notSavedRetrying: "Not saved — trying again",
  send: "Send",
  sendAgain: "Send again",
  attachFiles: "Attach files",
  attachmentRoom: "{used} of {limit} attached",
  removeFile: "Remove {name}",
  removeFileFailed: "The file could not be removed. Try again.",
  cancelUpload: "Cancel uploading {name}",
  dismiss: "Dismiss",
  uploading: "Uploading {name}",
  tooLarge: "Too large: a message can carry {limit} of attachments in all.",
  uploadOffline: "The upload stopped because the server could not be reached. Attach it again.",
  uploadFailed: "The file could not be attached. Try again.",
  waitForUploads: "Wait until the files finish uploading, or cancel them.",
  invalidAddresses: "These are not mail addresses: {addresses}",
  noRecipientsError: "Add at least one recipient.",
  tooManyRecipients: "A message can go to at most {count} people.",
  saveBeforeSend:
    "The draft could not be saved, so it was not sent. Check your connection and try again.",
  sendOffline: "The server could not be reached, so the message was not sent. Try again.",
  sendFailed: "The message could not be sent. Try again.",
  notEditable: "This message is being sent and cannot be changed now.",
  changeAccountFailed: "The sending account could not be changed.",
  discard: "Discard draft",
  discarded: "Draft discarded.",
  discardFailed: "The draft could not be discarded. Try again.",
  draftFailed: "The message could not load.",
  draftGone: "This draft no longer exists. It may have been sent or discarded.",
  queuedTitle: {
    one: "Sending in {count} second",
    other: "Sending in {count} seconds",
  },
  queuedToast: { one: "Sending in {count} second.", other: "Sending in {count} seconds." },
  sendCancelled: "Sending cancelled. The message is open again.",
  tooLate: "Too late: the message has already left.",
  sendingTitle: "Sending…",
  sendingBody: "Your mail server is taking the message. This usually takes a few seconds.",
  sentTitle: "Sent",
  rejectedTitle: "Some recipients were refused",
  rejectedBody:
    "Your mail server would not deliver to: {addresses}. Everyone else got the message.",
  failedTitle: "Not sent",
  failedBody:
    "Mail tried several times. Check the recipients and that your account is connected, then send again.",
  failedShort: "Not sent. Open it to see why and send again.",
  unknownTitle: "This message may or may not have been sent",
  unknownBody:
    "The connection to your mail server dropped right after it received the message, so Mail cannot tell whether it went out. Mail does not send it again by itself, to avoid sending it twice.",
  unknownAdvice:
    "Look in your Sent folder, or ask a recipient. If it is not there, send it again; if it is, discard this copy.",
  unknownShort: "May not have been sent. Open it to check.",
  noDrafts: "No drafts",
  noDraftsBody: "Messages you are writing, and messages waiting to leave, show up here.",
  draftsFailed: "Drafts could not load.",
  draft_draft: "Draft",
  draft_queued: "Sending soon",
  draft_sending: "Sending",
  draft_sent: "Sent",
  draft_failed: "Not sent",
  draft_unknown: "Check Sent",
  // Accounts
  accountsTitle: "Mail accounts",
  accountsDescription: "Your own mailboxes, read and sent from here. Only you can see them.",
  backToMail: "Back to Mail",
  addAccount: "Add account",
  welcomeTitle: "Connect your mailbox",
  welcomeBody:
    "Mail reads and sends from mailboxes you already have, over IMAP and SMTP. Start with your address and password.",
  connectTitle: "Connect an account",
  connectDescription: "Most providers are set up from the address alone.",
  emailAddress: "Email address",
  password: "Password",
  appPassword: "App password",
  passwordKept: "Kept encrypted on this workspace's server and only sent to your mail servers.",
  yourName: "Your name",
  yourNameHelp: "Shown to the people you write to.",
  servers: "Servers",
  username: "User name",
  usernameHelp: "Usually your full address. Leave it empty to use the address.",
  imapServer: "Incoming (IMAP) server",
  smtpServer: "Outgoing (SMTP) server",
  imapPort: "Incoming port",
  smtpPort: "Outgoing port",
  encryptedOnly: "Mail only uses encrypted connections: IMAP on 993 or 143, SMTP on 465 or 587.",
  enterServers: "Enter servers myself",
  connect: "Connect",
  cancel: "Cancel",
  testing: "Testing the connection…",
  testingBody: "Signing in to your servers. This can take up to half a minute.",
  connected: "{email} is connected. Your mail is on its way.",
  settingsFound: "Settings for {provider} found",
  settingsFoundBody: "Mail fills in the servers for you.",
  srvFound: "Servers found for your domain",
  srvFoundBody: "You will see them before your password is sent.",
  noSettingsFound: "No settings known for {domain}",
  noSettingsFoundBody: "Enter your servers below. Your provider's help pages list them.",
  oauthOnlyTitle: "{provider} cannot be connected yet",
  oauthOnlyBody:
    "These accounts need sign-in with the provider (OAuth2) and no longer accept passwords from mail apps. Mail does not support that yet.",
  appPasswordTitle: "{provider} needs an app password",
  appPasswordBody:
    "Your normal password will be refused. Create an app password in your account's security settings (it needs two-step verification) and paste it here.",
  appPasswordHow: "How to create one for {provider}",
  confirmTitle: "Check these servers",
  confirmBody:
    "They were found in your domain's DNS, which anyone on the network path could have changed. Your password goes to them only if you confirm.",
  useTheseServers: "Use these servers",
  enterServersMyself: "Change them",
  authFailed: "The server refused the address or password. Check them and try again.",
  authFailedAppPassword:
    "The server refused the password. {provider} needs an app password, not your account password.",
  unreachable: "{host} cannot be reached. Check the server name and port, or try again later.",
  tlsFailed:
    "The secure connection to {host} failed: its certificate did not match or is not trusted. Check the server name.",
  hostNotAllowed:
    "{host} points to a private or local network address, which Mail does not connect to.",
  accountExists: "This address is already connected.",
  tooManyAccounts: "You have connected as many accounts as Mail allows.",
  settingsRequired: "No settings are known for this address. Enter the servers.",
  passwordRequired: "Enter the password to use other servers.",
  busy: "Your mail server is busy. Try again in a moment.",
  signature: "Signature",
  signatureHelp: "Added under new messages and replies. Plain text.",
  remoteImagesSetting: "Pictures from the internet",
  imagesAsk: "Ask before loading",
  imagesAlwaysAll: "Always load (through the workspace's server)",
  remoteImagesHelp: "Senders can tell when pictures load. Asking first keeps that private.",
  changeServers: "Change servers or password",
  newPassword: "New password",
  newPasswordHelp: "Leave it empty to keep the current one.",
  save: "Save",
  accountSaved: "Account saved.",
  syncNow: "Check for mail",
  removeAccount: "Remove account",
  marksDeletedOnlyTitle: "Deleting only marks messages here",
  marksDeletedOnly:
    "This server cannot remove a single message for good. Deleted messages are hidden here but stay on the server, marked, until another mail app removes them.",
  removeTitle: "Remove {email}?",
  removeBody:
    "Its copied mail, drafts and saved password are deleted from this workspace. Your mailbox at your provider is not touched: everything stays there, and you can connect it again later.",
  accountRemoved: "{email} was removed.",
  privacyNote:
    "Your mail is private: workspace owners and admins cannot read it. Microsoft 365 and Outlook.com accounts cannot be connected yet.",
  mailFailed: "Mail could not load.",
  // Keyboard and search help
  shortcutsWhere: "They work while the list or a message has focus, not while you type.",
  keyNext: "Next message",
  keyPrevious: "Previous message",
  keyOpen: "Open",
  keyStar: "Star or unstar",
  keyUnread: "Mark as read or unread",
  keySelect: "Select",
  keySearch: "Search",
  keyHelp: "This list",
  keyClose: "Close the message",
  searchOperators: "Search operators",
  opFrom: "From a sender",
  opTo: "To or copied to someone",
  opSubject: "Words in the subject",
  opAttachment: "With attachments",
  opUnread: "Unread",
  opStarred: "Starred",
  opIn: "In a folder: inbox, sent, drafts, archive, trash, junk",
  opAfter: "After a day",
  opBefore: "Before a day",
  opPhrase: "These words together",
  // Errors
  retry: "Try again",
  loading: "Loading…",
  offline: "The server could not be reached. Check your connection.",
  notFound: "It no longer exists. It may have been moved or deleted.",
  serverError: "Something went wrong on the server. Try again.",
  fieldMissing: "Fill in “{label}”.",
  fieldEmail: "Enter an email address, like name@example.com.",
  fieldFormat: "Check the format of “{label}”.",
} satisfies Readonly<Record<string, Entry>>

export type TextKey = keyof typeof en

export type Table = { readonly [K in TextKey]: (typeof en)[K] extends Plural ? Plural : string }

export type Translate = (key: TextKey, values?: Readonly<Record<string, string | number>>) => string

/** Spanish and Portuguese load on first use, so a reader downloads one language only. */
const LOADERS: Readonly<Record<"es" | "pt", () => Promise<{ readonly table: Table }>>> = {
  es: () => import("./i18n-es.ts"),
  pt: () => import("./i18n-pt.ts"),
}

/** Tables by language once loaded; English is always there. */
const ready = new Map<string, Table>([["en", en]])
const loading = new Map<string, Promise<Table>>()

const languageOf = (locale: string): "en" | "es" | "pt" => {
  const language = locale.toLowerCase().split("-")[0]
  return language === "es" || language === "pt" ? language : "en"
}

/** The table for a locale: `es-*` and `pt-*` have their own, anything else reads English. */
export const loadTable = (locale: string): Promise<Table> => {
  const language = languageOf(locale)
  if (language === "en") return Promise.resolve(en)
  let table = loading.get(language)
  if (table === undefined) {
    table = LOADERS[language]().then((module) => {
      ready.set(language, module.table)
      return module.table
    })
    loading.set(language, table)
  }
  return table
}

export const translator = (table: Table, locale: string): Translate => {
  const plurals = new Intl.PluralRules(locale)
  return (key, values = {}) => {
    const entry: Entry = table[key]
    const text =
      typeof entry === "string"
        ? entry
        : plurals.select(Number(values["count"] ?? 0)) === "one"
          ? entry.one
          : entry.other
    return text.replace(/\{(\w+)\}/g, (match, name: string) =>
      name in values ? String(values[name]) : match,
    )
  }
}

/**
 * `t` in the reader's language, and that language for dates and numbers. The first page in Spanish
 * or Portuguese waits (suspends) for its table.
 */
export const useT = (): { readonly t: Translate; readonly locale: string } => {
  const { locale } = useHost()
  const table = ready.get(languageOf(locale)) ?? use(loadTable(locale))
  return useMemo(() => ({ t: translator(table, locale), locale }), [table, locale])
}
