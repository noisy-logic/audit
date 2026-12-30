/**
 * GitHub's texts in English, Spanish (`i18n-es.ts`) and Brazilian Portuguese (`i18n-pt.ts`), in
 * the reader's language, English otherwise. `{name}` marks a value. Spanish and Portuguese load on
 * first use, so a reader downloads one language only.
 */
const en = {
  // Cards
  github: "GitHub",
  linkOnGitHub: "Link on GitHub",
  connectAccount: "Connect your GitHub account",
  connectToSee: "Connect your GitHub account to see it here",
  openOnGitHub: "Open on GitHub",
  createTask: "Create task",
  moreLabels: "+{count}",
  assignees: "Assignees",
  updated: "Updated {when}",
  stars: "{count} stars",
  Passing: "Checks passing",
  Failing: "Checks failing",
  Pending: "Checks pending",
  Approved: "Approved",
  "Changes requested": "Changes requested",
  "Review required": "Review required",
  // Creating a task from a card
  createTaskTitle: "Create a task from this item",
  title: "Title",
  project: "Project",
  noProjects: "There is no project where you may add tasks.",
  titleShared: "Everyone who can see the project sees this title.",
  create: "Create",
  cancel: "Cancel",
  taskCreated: "Task created",
  taskCreatedNotTracked: "Task created, but it does not track the item: {reason}",
  openTask: "Open",
  // The task's section
  tracked: "Tracked issues and pull requests",
  nothingTracked: "This task tracks no issue or pull request.",
  trackHint: "Paste an address, or search by words.",
  addressOrWords: "Issue or pull request",
  track: "Track",
  stopTracking: "Stop tracking {name}",
  stopped: "No longer tracked",
  trackedToast: "Tracking {name}",
  searching: "Searching…",
  noResults: "Nothing found among the repositories this workspace reads.",
  searchFailed: "Search did not work. Try again in a moment.",
  suggestions: "Mention this task",
  dismiss: "Dismiss {name}",
  pausedTitle: "Tracking is paused",
  paused_not_connected:
    "The person who tracks these items has no GitHub account connected any more. It resumes when they connect one again.",
  paused_github_access:
    "The GitHub account of the person who tracks them lost access to an item. It resumes once the account can read it again.",
  paused_task_access:
    "The person who tracks these items may no longer move this task. Someone who may can track them again.",
  paused_delegation:
    "The person who tracks these items took back their permission for GitHub to act for them. Tracking them again gives it back.",
  paused_no_column:
    "The board has no column to move the task to. Pick one in the project's GitHub settings.",
  trackedBy: "Moves the task when it is closed or merged",
  readOnly: "Audit only reads GitHub: tracking moves this task, never the issue.",
  hiddenItem: "An item you cannot see on GitHub",
  stopTrackingHidden: "Stop tracking this item",
  privateItem: "Private",
  shareLabel: "Share its title and assignees with the task",
  shareHelp:
    "On: the task may take this item's title and assignees, and everyone who can see the task ({count} people) will see them.",
  shareHelpMore:
    "On: the task may take this item's title and assignees, and everyone who can see the task ({count} people or more) will see them.",
  sharedToast: "Its title and assignees are shared with the task",
  unsharedToast: "No longer shared",
  // Marks on tasks' cards
  markPaused: "GitHub tracking paused",
  markIssueOpen: "Issue open",
  markIssueClosed: "Issue closed",
  markPullOpen: "Pull request open",
  markPullMerged: "Pull request merged",
  markPullClosed: "Pull request closed without merging",
  markUnknown: "Tracks an item on GitHub",
  markItems: "{count} GitHub items, {open} open",
  markItemsDone: "{count} GitHub items, all finished",
  // The person's account
  accountTitle: "Your GitHub account",
  accountWhat:
    "With your own GitHub account you see cards of private repositories your account can read, and tasks can track issues and pull requests. Audit only reads from GitHub; it never writes to it.",
  connect: "Connect",
  connectOn: "Connect on {host}",
  disconnect: "Disconnect",
  disconnectTitle: "Disconnect your GitHub account?",
  disconnectText:
    "Audit revokes its access at GitHub. You no longer see private cards, and tasks you track pause until you connect again.",
  connectedAs: "Connected as {login}",
  connectedSince: "Since {date}. Renewed automatically.",
  inUse: "In use",
  notUsed: "Not used",
  notUsedText:
    "This workspace no longer lets you connect a GitHub account, so Audit does not use this one.",
  noApps: "GitHub is not set up in this workspace yet. An owner or admin can set it up.",
  noAppsYet: "GitHub is not set up in this workspace yet.",
  setUpGitHub: "Set up GitHub",
  mayNotConnect: "This workspace does not let you connect a GitHub account.",
  connected: "GitHub account connected",
  disconnected: "GitHub account disconnected",
  error_state: "That link expired or was opened in another browser. Start again.",
  error_code: "GitHub did not send the sign-in back. Start again.",
  error_access_denied: "You did not authorize the app on GitHub.",
  error_taken: "That GitHub account is linked to another person here.",
  error_github: "GitHub did not answer. Try again in a moment.",
  error_forbidden: "You may not do that here.",
  error_app: "That app is no longer set up here.",
  error_conversion: "GitHub did not hand over the app. Register it again.",
  error_owner: "That organization or account is not allowed in this workspace.",
  error_installation: "That installation is not one your GitHub account can see.",
  // Set-up
  setupTitle: "Set up GitHub",
  readOnlyTitle: "Audit never writes to GitHub",
  readOnlyText:
    "The app asks for read-only permissions. Audit shows cards and moves tasks here; it never comments, labels, closes or changes anything on GitHub.",
  registerTitle: "Register a GitHub App",
  registerAnother: "Register another app",
  setupWhat:
    "A GitHub App is how GitHub lets a service such as Audit read repositories, with permissions you grant and can take back at any time. Setting it up takes three steps:",
  setupStep1:
    "Register the app. GitHub opens with its settings filled in; choose Create GitHub App there and you come back here.",
  setupStep2:
    "Install it on the organization or account whose repositories Audit may read, and choose which ones.",
  setupStep3:
    "Each person then connects their own GitHub account, to see cards of private repositories.",
  registerText:
    "Your browser goes to GitHub with the app's settings filled in, and comes back here with its keys.",
  host: "Host",
  organization: "Organization",
  organizationHelp:
    "The organization that will own the app. Recommended: without one, the app belongs to your personal GitHub account.",
  organizationPlaceholder: "acme",
  publicApp: "Public app",
  publicHelp:
    "Lets other accounts install it, for several organizations. Audit ignores installations until you confirm them.",
  register: "Register on GitHub",
  personalWarningTitle: "A person owns this app",
  personalWarning:
    "{owner}'s personal GitHub account owns this app. Whoever owns it can make new keys for it and act as Audit towards GitHub, and keeps that power after leaving. Transfer it to an organization on GitHub: the app's settings, Advanced, Transfer ownership.",
  personalWarningBefore:
    "Without an organization, the app will belong to your personal GitHub account: you alone could manage it, and you keep its keys if you leave.",
  transfer: "Transfer on GitHub",
  appTitle: "{slug} on {host}",
  owner: "Owner",
  ownerOrganization: "{owner}, an organization",
  ownerPerson: "{owner}, a person",
  events: "Events",
  mode_webhooks: "Webhooks arrive",
  mode_delivery_log: "Read from the delivery log every minute",
  mode_polling: "Neither arrives: GitHub is asked every minute",
  mode_none: "No events yet",
  lastError: "Last failure {when}: {error}",
  installations: "Installations",
  noInstallations: "Not installed on any account yet.",
  install: "Install on an account",
  confirm: "Confirm",
  remove: "Remove",
  removeInstallationTitle: "Remove the installation on {account}?",
  removeInstallation: "Remove the installation on {account}",
  removeInstallationText:
    "Audit forgets it and drops the cards it fetched. To uninstall the app, do it on GitHub as well.",
  confirmed: "Confirmed",
  pending: "Waiting for confirmation",
  suspended: "Suspended on GitHub",
  organizationKind: "Organization",
  personKind: "Personal account",
  removeApp: "Remove app",
  removeAppTitle: "Remove {slug}?",
  removeAppText:
    "Audit forgets its keys, its installations and everyone's linked accounts. Delete it on GitHub too.",
  deliveries: "Deliveries",
  noDeliveries: "No deliveries yet.",
  showDeliveries: "Show deliveries",
  hideDeliveries: "Hide deliveries",
  state_handled: "Handled",
  state_waiting: "Waiting",
  state_failing: "Failing, tried {count} times",
  source_webhook: "webhook",
  source_log: "delivery log",
  registered: "App registered. Install it on an account next.",
  installed: "Installation confirmed",
  removed: "Removed",
  enterpriseHint: "Add a GitHub Enterprise Server host in the settings above.",
  needAccountToConfirm: "Connect your own GitHub account first: Audit confirms with it.",
  // Find
  findTitle: "Find on GitHub",
  findHint: "Issues and pull requests of the accounts this workspace reads, by words or address.",
  findLabel: "Search GitHub",
  failed: "Something went wrong",
} as const

export type TextKey = keyof typeof en

export type Table = { readonly [K in TextKey]: string }

export type Translate = (key: TextKey, values?: Readonly<Record<string, string | number>>) => string

const LOADERS: Readonly<Record<"es" | "pt", () => Promise<{ readonly table: Table }>>> = {
  es: () => import("./i18n-es.ts"),
  pt: () => import("./i18n-pt.ts"),
}

const loading = new Map<string, Promise<Table>>()

/** The table for a locale: `es-*` and `pt-*` have their own, anything else reads English. */
export const loadTable = (locale: string): Promise<Table> => {
  const language = locale.toLowerCase().split("-")[0]
  if (language !== "es" && language !== "pt") return Promise.resolve(en)
  let table = loading.get(language)
  if (table === undefined) {
    table = LOADERS[language]().then((module) => module.table)
    loading.set(language, table)
  }
  return table
}

export const translator =
  (table: Table): Translate =>
  (key, values = {}) =>
    table[key].replace(/\{(\w+)\}/g, (match, name: string) =>
      name in values ? String(values[name]) : match,
    )
