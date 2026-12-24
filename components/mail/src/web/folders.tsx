/** The folder pane: every account's folders with unread counts, all inboxes and the outbox. */
import { useHost } from "@audit/component-sdk/web"
import { Button } from "@audit/ui/button.tsx"
import { useQuery } from "@tanstack/react-query"
import {
  Archive,
  CircleAlert,
  File,
  Folder as FolderIcon,
  Inbox,
  Keyboard,
  OctagonAlert,
  RefreshCw,
  Send,
  Settings,
  SquarePen,
  Star,
  Trash2,
  Inbox as InboxStack,
  Clock,
  type LucideIcon,
} from "lucide-react"
import { keys, send, unreadCount, useDrafts, useFolders } from "./api.ts"
import { relativeTime } from "./format.ts"
import { type TextKey, useT } from "./i18n.ts"
import type { Account, Folder, FolderRole } from "./types.ts"
import { PageLink } from "./ui.tsx"

/** What the list shows. */
export type MailView =
  | { readonly kind: "inboxes" }
  | { readonly kind: "folder"; readonly accountId: string; readonly folderId: string }
  | { readonly kind: "outbox" }

const ROLE_ICONS: Readonly<Record<FolderRole, LucideIcon>> = {
  inbox: Inbox,
  sent: Send,
  drafts: File,
  trash: Trash2,
  junk: OctagonAlert,
  archive: Archive,
  all: InboxStack,
  flagged: Star,
}

/** A folder's name in the reader's language when it has a role. */
export const useFolderName = () => {
  const { t } = useT()
  return (folder: Folder) =>
    folder.role === null ? folder.name : t(`role_${folder.role}` satisfies TextKey)
}

/** How deep a folder sits under others, from its path and name. */
const depthOf = (folder: Folder) => {
  const separator = folder.path[folder.path.length - folder.name.length - 1]
  return separator === undefined ? 0 : Math.min(4, folder.path.split(separator).length - 1)
}

/** Unread mail in every inbox, for the badge and "All inboxes". */
export const useUnread = () => {
  const host = useHost()
  return useQuery({ queryKey: keys.unread, queryFn: () => unreadCount(host) })
}

function FolderButton({
  icon: Icon,
  label,
  count,
  countLabel,
  current,
  depth = 0,
  tone,
  onClick,
}: {
  readonly icon: LucideIcon
  readonly label: string
  readonly count: number
  readonly countLabel: string
  readonly current: boolean
  readonly depth?: number
  readonly tone?: "danger"
  readonly onClick: () => void
}) {
  return (
    <li>
      <button
        type="button"
        aria-current={current ? "page" : undefined}
        onClick={onClick}
        style={{ paddingInlineStart: `${0.5 + depth * 0.75}rem` }}
        className="x:flex x:h-8 x:w-full x:cursor-pointer x:items-center x:gap-2 x:rounded-md x:pe-2 x:text-start x:text-base x:text-fg x:outline-none x:hover:bg-tint x:focus-visible:outline-2 x:focus-visible:outline-focus x:aria-[current=page]:bg-tint x:aria-[current=page]:font-medium x:aria-[current=page]:text-fg-strong x:max-md:h-11"
      >
        <Icon aria-hidden="true" className="x:size-4 x:shrink-0 x:text-fg-muted" />
        <span className="x:min-w-0 x:flex-1 x:truncate">{label}</span>
        {count > 0 && (
          <span
            className={`x:text-xs x:tabular-nums ${tone === "danger" ? "x:font-medium x:text-danger" : "x:text-fg-muted"}`}
          >
            <span aria-hidden="true">{count}</span>
            <span className="x:sr-only">{countLabel}</span>
          </span>
        )}
      </button>
    </li>
  )
}

function AccountFolders({
  account,
  view,
  onSelect,
}: {
  readonly account: Account
  readonly view: MailView
  readonly onSelect: (view: MailView) => void
}) {
  const host = useHost()
  const { t, locale } = useT()
  const folders = useFolders(host, account.id)
  const folderName = useFolderName()
  const headingId = `mail-account-${account.id}`
  const failing = account.state !== "ok"
  return (
    <section aria-labelledby={headingId} className="x:flex x:flex-col x:gap-0.5">
      <div className="x:flex x:items-center x:gap-1 x:px-2 x:pt-3 x:pb-1">
        <h2
          id={headingId}
          className="x:m-0 x:min-w-0 x:flex-1 x:truncate x:text-xs x:font-medium x:text-fg-muted"
          title={account.email}
        >
          {account.email}
        </h2>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={t("syncAccount", { email: account.email })}
          onClick={() => {
            void send(host, "POST", `/accounts/${account.id}/sync`).then(
              () => host.toast.success(t("syncStarted")),
              () => host.toast.error(t("syncFailed")),
            )
          }}
        >
          <RefreshCw aria-hidden="true" />
        </Button>
      </div>
      {failing ? (
        <a
          href={host.href("/accounts")}
          onClick={(event) => {
            event.preventDefault()
            host.navigate("/accounts")
          }}
          className="x:mx-2 x:mb-1 x:flex x:items-start x:gap-1.5 x:rounded-md x:bg-danger/5 x:px-2 x:py-1.5 x:text-xs x:text-danger x:no-underline x:hover:bg-danger/10 x:focus-visible:outline-2 x:focus-visible:outline-focus"
        >
          <CircleAlert aria-hidden="true" className="x:mt-px x:size-3.5 x:shrink-0" />
          <span>
            {t(`state_${account.state}` satisfies TextKey)} {t("fixAccount")}
          </span>
        </a>
      ) : (
        account.lastSyncAt !== null && (
          <p className="x:m-0 x:flex x:items-center x:gap-1 x:px-2 x:pb-1 x:text-xs x:text-fg-muted">
            <Clock aria-hidden="true" className="x:size-3" />
            {t("syncedAgo", { when: relativeTime(account.lastSyncAt, locale) })}
          </p>
        )
      )}
      {folders.isPending ? (
        <p className="x:m-0 x:px-2 x:text-xs x:text-fg-muted">{t("loading")}</p>
      ) : folders.isError ? (
        <p className="x:m-0 x:px-2 x:text-xs x:text-danger">
          {t("foldersFailed")}{" "}
          <button
            type="button"
            className="x:cursor-pointer x:text-link x:underline"
            onClick={() => void folders.refetch()}
          >
            {t("retry")}
          </button>
        </p>
      ) : (
        <ul className="x:m-0 x:flex x:list-none x:flex-col x:gap-0.5 x:p-0">
          {folders.data
            .filter((folder) => folder.selectable)
            .map((folder) => (
              <FolderButton
                key={folder.id}
                icon={folder.role === null ? FolderIcon : ROLE_ICONS[folder.role]}
                label={folderName(folder)}
                count={folder.role === "sent" || folder.role === "trash" ? 0 : folder.unread}
                countLabel={t("unreadCount", { count: folder.unread })}
                depth={folder.role === null ? depthOf(folder) : 0}
                current={view.kind === "folder" && view.folderId === folder.id}
                onClick={() =>
                  onSelect({ kind: "folder", accountId: account.id, folderId: folder.id })
                }
              />
            ))}
        </ul>
      )}
    </section>
  )
}

export function FolderPane({
  accounts,
  view,
  onSelect,
  onCompose,
  onHelp,
}: {
  readonly accounts: ReadonlyArray<Account>
  readonly view: MailView
  readonly onSelect: (view: MailView) => void
  readonly onCompose: () => void
  readonly onHelp: () => void
}) {
  const host = useHost()
  const { t } = useT()
  const unread = useUnread()
  const drafts = useDrafts(host)
  const troubled = (drafts.data ?? []).filter(
    (draft) => draft.state === "failed" || draft.state === "unknown",
  ).length
  return (
    <nav aria-label={t("folders")} className="x:flex x:h-full x:min-h-0 x:flex-col x:gap-2 x:p-2">
      <Button onClick={onCompose} aria-keyshortcuts="c" className="x:w-full">
        <SquarePen aria-hidden="true" />
        {t("compose")}
      </Button>
      <div className="x:flex x:min-h-0 x:flex-1 x:flex-col x:overflow-y-auto">
        <ul className="x:m-0 x:flex x:list-none x:flex-col x:gap-0.5 x:p-0">
          {accounts.length > 1 && (
            <FolderButton
              icon={InboxStack}
              label={t("allInboxes")}
              count={unread.data ?? 0}
              countLabel={t("unreadCount", { count: unread.data ?? 0 })}
              current={view.kind === "inboxes"}
              onClick={() => onSelect({ kind: "inboxes" })}
            />
          )}
          <FolderButton
            icon={Send}
            label={t("outbox")}
            count={troubled}
            countLabel={t("needAttention", { count: troubled })}
            tone="danger"
            current={view.kind === "outbox"}
            onClick={() => onSelect({ kind: "outbox" })}
          />
        </ul>
        {accounts.map((account) => (
          <AccountFolders key={account.id} account={account} view={view} onSelect={onSelect} />
        ))}
      </div>
      <div className="x:flex x:flex-col x:gap-0.5 x:border-t x:border-hairline x:pt-2">
        <PageLink path="/accounts" variant="ghost" className="x:justify-start">
          <Settings aria-hidden="true" />
          {t("accounts")}
        </PageLink>
        <Button variant="ghost" className="x:justify-start" onClick={onHelp} aria-keyshortcuts="?">
          <Keyboard aria-hidden="true" />
          {t("shortcuts")}
        </Button>
      </div>
    </nav>
  )
}
