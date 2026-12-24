/**
 * The mail page: folders, the list and the reading pane side by side, or one at a time below
 * 768 px and when the reading pane is off. Keyboard shortcuts work while the list or a message has
 * focus, never while typing.
 */
import { EmptyState, LoadingRows, useHost } from "@audit/component-sdk/web"
import { Button } from "@audit/ui/button.tsx"
import { Checkbox } from "@audit/ui/checkbox.tsx"
import { Input } from "@audit/ui/input.tsx"
import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "@audit/ui/menu.tsx"
import { Sheet, SheetContent, SheetTitle } from "@audit/ui/sheet.tsx"
import { useQueryClient } from "@tanstack/react-query"
import {
  Archive,
  CircleAlert,
  FolderInput,
  History,
  Inbox,
  Mail,
  MailOpen,
  Maximize2,
  Menu as MenuIcon,
  Minus,
  Search,
  SearchX,
  SlidersHorizontal,
  Star,
  Trash2,
  X,
} from "lucide-react"
import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useMailActions } from "./actions.ts"
import {
  type ListRow,
  type ListSource,
  keys,
  rowOfThread,
  send,
  useAccounts,
  useFolders,
  useList,
  useThread,
} from "./api.ts"
import { type StartDraft, useComposeFlow } from "./compose-flow.ts"
import { Composer, type ComposerProps } from "./composer.tsx"
import { FolderPane, type MailView, useFolderName } from "./folders.tsx"
import type { MailtoLink } from "./format.ts"
import { HelpDialog } from "./help.tsx"
import { useT } from "./i18n.ts"
import { ListPane } from "./list.tsx"
import { useMailRealtime, useNarrow, usePreferences } from "./live.ts"
import { OutboxList } from "./outbox.tsx"
import { errorText, MessageBody, ReaderToolbar, ThreadView } from "./reader.tsx"
import type { Account, ComposeMode, MessageAction, Thread } from "./types.ts"
import type { VirtualListHandle } from "./virtual-list.tsx"
import { IconButton, Notice } from "./ui.tsx"

/** What the reading pane shows. `row` is the list row it was opened from, when it was. */
interface Opened {
  readonly kind: "thread" | "message"
  readonly id: string
  /** The message to scroll to in a conversation. */
  readonly focusId: string | null
  readonly row: ListRow | null
}

const EDITABLE_TARGET =
  "input, textarea, select, [contenteditable=''], [contenteditable='true'], [role='dialog'], [role='menu'], [role='listbox']"

/** A conversation opened by link, as a list row, so the toolbar can act on it. */
const rowFromThread = (thread: Thread, focusId: string | null): ListRow | null => {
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

function DockedComposer({
  draftId,
  onReplaced,
  onClose,
  onQueued,
}: {
  readonly draftId: string
  readonly onReplaced: (draftId: string) => void
  readonly onClose: () => void
  readonly onQueued: ComposerProps["onQueued"]
}) {
  const host = useHost()
  const { t } = useT()
  const [minimised, setMinimised] = useState(false)
  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Escape closes the window from any of its fields
    <section
      aria-label={t("composerWindow")}
      className={`x:fixed x:end-4 x:bottom-0 x:z-40 x:flex x:w-[34rem] x:max-w-[calc(100vw-2rem)] x:flex-col x:rounded-t-xl x:bg-surface x:shadow-popup x:ring-1 x:ring-line ${minimised ? "" : "x:h-[min(36rem,calc(100dvh-5rem))]"}`}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault()
          onClose()
        }
      }}
    >
      <Composer
        draftId={draftId}
        focusOnOpen
        onReplaced={onReplaced}
        onDone={onClose}
        onQueued={onQueued}
        chrome={(title, status) => (
          <div className="x:flex x:shrink-0 x:items-center x:gap-2 x:rounded-t-xl x:bg-recessed x:py-1 x:ps-3 x:pe-1">
            <h2 className="x:m-0 x:min-w-0 x:flex-1 x:truncate x:text-sm x:font-semibold">
              {title}
            </h2>
            {status}
            <IconButton
              label={minimised ? t("restore") : t("minimise")}
              icon={Minus}
              onClick={() => setMinimised((value) => !value)}
            />
            <IconButton
              label={t("openFull")}
              icon={Maximize2}
              onClick={() => host.navigate(`/compose/${draftId}`)}
            />
            <IconButton label={t("closeComposer")} icon={X} onClick={onClose} />
          </div>
        )}
      />
    </section>
  )
}

/** The reading pane for a conversation or a message, with its toolbar. */
function Reader({
  opened,
  row,
  narrowOrFull,
  onBack,
  onAct,
  onReply,
  onMailto,
}: {
  readonly opened: Opened
  /** The open conversation or message as the caches hold it now, for the toolbar. */
  readonly row: ListRow | null
  readonly narrowOrFull: boolean
  readonly onBack: () => void
  readonly onAct: (row: ListRow, action: MessageAction, folderId?: string) => void
  readonly onReply: (messageId: string, mode: ComposeMode) => void
  readonly onMailto: (link: MailtoLink) => void
}) {
  const host = useHost()
  const thread = useThread(host, opened.kind === "thread" ? opened.id : "")
  const commands = { onReply, onMailto }
  const replyTarget =
    opened.kind === "message" ? opened.id : (thread.data?.messages.at(-1)?.id ?? null)
  return (
    <div className="x:flex x:min-h-0 x:flex-1 x:flex-col">
      {row !== null && (
        <ReaderToolbar
          accountId={row.message.accountId}
          folderId={row.message.folderId}
          flagged={row.thread?.flagged ?? row.message.flagged}
          seen={row.thread === null ? row.message.seen : row.thread.unreadCount === 0}
          onBack={narrowOrFull ? onBack : null}
          onAct={(action, folderId) => onAct(row, action, folderId)}
          onReply={(mode) => replyTarget !== null && onReply(replyTarget, mode)}
        />
      )}
      <div className="x:min-h-0 x:flex-1 x:overflow-y-auto" data-mail-reader>
        {opened.kind === "thread" ? (
          <ThreadView threadId={opened.id} focusId={opened.focusId} commands={commands} />
        ) : (
          <div className="x:p-4 x:max-md:p-3">
            <MessageBody id={opened.id} commands={commands} headingLevel="h2" />
          </div>
        )}
      </div>
    </div>
  )
}

export interface MailAppProps {
  /** A conversation opened by link (a notification or a search result). */
  readonly threadId?: string
  readonly messageId?: string | null
}

export function MailApp({ threadId, messageId = null }: MailAppProps) {
  const host = useHost()
  const client = useQueryClient()
  const { t } = useT()
  useMailRealtime()
  const accounts = useAccounts(host)
  const narrow = useNarrow()
  const [preferences, setPreferences] = usePreferences()
  const [view, setView] = useState<MailView | null>(null)
  const [searchText, setSearchText] = useState("")
  const [search, setSearch] = useState("")
  const [opened, setOpened] = useState<Opened | null>(
    threadId === undefined ? null : { kind: "thread", id: threadId, focusId: messageId, row: null },
  )
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [activeIndex, setActiveIndex] = useState(0)
  const [docked, setDocked] = useState<string | null>(null)
  const [help, setHelp] = useState(false)
  const [foldersOpen, setFoldersOpen] = useState(false)
  const [arrivedAbove, setArrivedAbove] = useState(0)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const anchorIndex = useRef<number | null>(null)
  const listRef = useRef<VirtualListHandle>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const act = useMailActions()
  const folderName = useFolderName()

  const accountList: ReadonlyArray<Account> = accounts.data?.accounts ?? []
  const firstAccount = accountList[0]

  // The first visit leads to connecting an account.
  useEffect(() => {
    if (accounts.data !== undefined && accounts.data.accounts.length === 0)
      host.navigate("/accounts", { replace: true })
  }, [accounts.data, host])

  const folders = useFolders(
    host,
    view?.kind === "folder" ? view.accountId : (firstAccount?.id ?? ""),
  )
  // Every inbox when there are several accounts, the only account's inbox otherwise.
  const currentView: MailView | null =
    view ??
    (accountList.length > 1
      ? { kind: "inboxes" }
      : firstAccount === undefined
        ? null
        : (() => {
            const inbox = folders.data?.find((folder) => folder.role === "inbox")
            return inbox === undefined
              ? null
              : { kind: "folder", accountId: firstAccount.id, folderId: inbox.id }
          })())
  const currentFolder =
    currentView?.kind === "folder"
      ? (folders.data?.find((folder) => folder.id === currentView.folderId) ?? null)
      : null

  const source: ListSource | null =
    search.trim() !== ""
      ? { kind: "search", text: search.trim(), accountId: null }
      : currentView?.kind === "folder"
        ? { kind: "folder", folderId: currentView.folderId, threads: preferences.threads }
        : currentView?.kind === "inboxes"
          ? { kind: "inboxes" }
          : null
  const list = useList(host, source)
  const rows = useMemo(() => list.data?.pages.flatMap((page) => page.items) ?? [], [list.data])

  // A new folder or search starts at the top with nothing chosen.
  const sourceKey = JSON.stringify(source)
  const [shownSource, setShownSource] = useState(sourceKey)
  if (shownSource !== sourceKey) {
    setShownSource(sourceKey)
    setSelected(new Set())
    setActiveIndex(0)
    setArrivedAbove(0)
  }

  const openKey = opened?.row?.key ?? opened?.id ?? null
  // The open row as the list holds it now, so its read and star state follow every change; a
  // conversation opened by link (or gone from the list) reads its cached conversation instead.
  const openedThread = useThread(host, opened?.kind === "thread" ? opened.id : "")
  const openedRow =
    opened === null
      ? null
      : (rows.find((row) => row.key === openKey) ??
        (openedThread.data === undefined
          ? opened.row
          : rowFromThread(openedThread.data, opened.focusId)))
  const paneOff = preferences.pane === "off"
  const showList = opened === null || (!narrow && !paneOff)
  const showReader = opened !== null || (!narrow && !paneOff)

  const focusRow = useCallback((index: number) => {
    requestAnimationFrame(() =>
      root.current?.querySelector<HTMLElement>(`[data-row-index="${index}"]`)?.focus(),
    )
  }, [])

  const openRow = useCallback(
    (row: ListRow, index: number) => {
      setActiveIndex(index)
      setOpened({
        kind: row.thread === null ? "message" : "thread",
        id: row.thread === null ? row.message.id : row.key,
        focusId: null,
        row,
      })
      if (row.thread === null ? !row.message.seen : row.thread.unreadCount > 0)
        void act({ action: "read", rows: [row], quiet: true })
    },
    [act],
  )

  const closeReader = useCallback(() => {
    setOpened(null)
    if (threadId !== undefined) host.navigate("/", { replace: true })
    focusRow(activeIndex)
  }, [activeIndex, focusRow, host, threadId])

  /** Acts on rows; when the open one leaves the list, the next one opens. */
  const actOn = useCallback(
    (targets: ReadonlyArray<ListRow>, action: MessageAction, folderId?: string) => {
      const leaves =
        action === "archive" ||
        action === "move" ||
        action === "delete" ||
        action === "spam" ||
        action === "not_spam"
      if (leaves && opened !== null && targets.some((row) => row.key === openKey)) {
        const index = rows.findIndex((row) => row.key === openKey)
        const remaining = rows.filter((row) => !targets.some((target) => target.key === row.key))
        const next = remaining[Math.min(index, remaining.length - 1)]
        if (next === undefined || narrow || paneOff) closeReader()
        else openRow(next, remaining.indexOf(next))
      }
      void act({ action, rows: targets, ...(folderId === undefined ? {} : { folderId }) })
      if (leaves) setSelected(new Set())
    },
    [act, closeReader, narrow, openKey, openRow, opened, paneOff, rows],
  )

  const flow = useComposeFlow(
    useCallback(
      (draftId: string) => {
        if (narrow) host.navigate(`/compose/${draftId}`)
        else setDocked(draftId)
      },
      [host, narrow],
    ),
  )
  const compose = (input?: Partial<Extract<StartDraft, { accountId: string }>>) => {
    const accountId =
      input?.accountId ??
      (currentView?.kind === "folder" ? currentView.accountId : firstAccount?.id)
    if (accountId === undefined) return
    void flow.start({ ...input, accountId })
  }
  const reply = useCallback(
    (id: string, mode: ComposeMode) => void flow.start({ reply: { messageId: id, mode } }),
    [flow],
  )

  const onCheck = useCallback(
    (row: ListRow, index: number, range: boolean) => {
      setSelected((current) => {
        const next = new Set(current)
        const from = anchorIndex.current
        if (range && from !== null) {
          const on = !current.has(row.key)
          for (let i = Math.min(from, index); i <= Math.max(from, index); i++) {
            const key = rows[i]?.key
            if (key === undefined) continue
            if (on) next.add(key)
            else next.delete(key)
          }
        } else if (next.has(row.key)) next.delete(row.key)
        else next.add(row.key)
        return next
      })
      anchorIndex.current = index
    },
    [rows],
  )

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return
    const target = event.target as HTMLElement
    if (target.closest(EDITABLE_TARGET) !== null) return
    const inReader = target.closest("[data-mail-reader], [data-mail-reader-frame]") !== null
    if (!inReader && target.closest("[data-mail-list]") === null) return
    const active = rows[activeIndex]
    const current = inReader ? openedRow : (active ?? null)
    const chosen = rows.filter((row) => selected.has(row.key))
    const targets = !inReader && chosen.length > 0 ? chosen : current === null ? [] : [current]
    const move = (delta: number) => {
      const index = Math.max(0, Math.min(rows.length - 1, activeIndex + delta))
      const row = rows[index]
      if (row === undefined) return
      setActiveIndex(index)
      listRef.current?.reveal(index)
      if (inReader) openRow(row, index)
      else focusRow(index)
    }
    const handled = (() => {
      switch (event.key) {
        case "j":
          move(1)
          return true
        case "k":
          move(-1)
          return true
        case "o":
          if (active !== undefined) openRow(active, activeIndex)
          return active !== undefined
        case "x":
          if (active !== undefined) onCheck(active, activeIndex, false)
          return active !== undefined
        case "e":
          if (targets.length > 0) actOn(targets, "archive")
          return true
        case "#":
          if (targets.length > 0) actOn(targets, "delete")
          return true
        case "s": {
          if (targets.length === 0) return true
          const starred = targets.every((row) => row.thread?.flagged ?? row.message.flagged)
          actOn(targets, starred ? "unstar" : "star")
          return true
        }
        case "u": {
          if (targets.length === 0) return true
          const read = targets.every((row) =>
            row.thread === null ? row.message.seen : row.thread.unreadCount === 0,
          )
          actOn(targets, read ? "unread" : "read")
          return true
        }
        case "r":
        case "a":
        case "f": {
          const messageIdOf = opened?.kind === "message" ? opened.id : null
          const id =
            messageIdOf ??
            (opened !== null
              ? client.getQueryData<Thread>(keys.thread(opened.id))?.messages.at(-1)?.id
              : current?.message.id)
          if (id === undefined) return true
          reply(id, event.key === "r" ? "reply" : event.key === "a" ? "reply_all" : "forward")
          return true
        }
        case "c":
          compose()
          return true
        case "/":
          searchInput.current?.focus()
          return true
        case "?":
          setHelp(true)
          return true
        case "Escape":
          if (opened !== null) closeReader()
          return opened !== null
        default:
          return false
      }
    })()
    if (handled) event.preventDefault()
  }

  if (accounts.isPending)
    return (
      <div className="x:flex-1 x:p-6">
        <LoadingRows rows={8} />
      </div>
    )
  if (accounts.isError)
    return (
      <div className="x:flex-1 x:p-6">
        <Notice
          tone="danger"
          announce="alert"
          icon={CircleAlert}
          title={t("mailFailed")}
          actions={
            <Button size="sm" variant="outline" onClick={() => void accounts.refetch()}>
              {t("retry")}
            </Button>
          }
        >
          {errorText(accounts.error, t)}
        </Notice>
      </div>
    )

  const title =
    search.trim() !== ""
      ? t("searchResults")
      : currentView?.kind === "inboxes"
        ? t("allInboxes")
        : currentView?.kind === "outbox"
          ? t("outbox")
          : currentFolder === null
            ? t("mail")
            : folderName(currentFolder)
  const chosenRows = rows.filter((row) => selected.has(row.key))
  const allChecked = rows.length > 0 && chosenRows.length === rows.length
  const someChecked = chosenRows.length > 0 && !allChecked
  const showRecipients = currentFolder?.role === "sent" || currentFolder?.role === "drafts"
  const loadOlder = async () => {
    if (currentFolder === null) return
    setLoadingOlder(true)
    try {
      await send(host, "POST", `/folders/${currentFolder.id}/older`, {})
      await list.refetch()
    } catch {
      host.toast.error(t("olderFailed"))
    } finally {
      setLoadingOlder(false)
    }
  }
  const selectView = (next: MailView) => {
    setView(next)
    setSearch("")
    setSearchText("")
    setOpened(null)
    setFoldersOpen(false)
  }

  const folderPane = currentView !== null && (
    <FolderPane
      accounts={accountList}
      view={currentView}
      onSelect={selectView}
      onCompose={() => {
        setFoldersOpen(false)
        compose()
      }}
      onHelp={() => setHelp(true)}
    />
  )

  const bulk = chosenRows.length > 0 && (
    <div
      role="toolbar"
      aria-label={t("selectionActions")}
      className="x:flex x:items-center x:gap-0.5"
    >
      <span className="x:px-1 x:text-sm x:text-fg-muted" aria-live="polite">
        {t("selectedCount", { count: chosenRows.length })}
      </span>
      <IconButton
        label={t("archive")}
        icon={Archive}
        shortcut="e"
        onClick={() => actOn(chosenRows, "archive")}
      />
      <IconButton
        label={t("delete")}
        icon={Trash2}
        shortcut="#"
        onClick={() => actOn(chosenRows, "delete")}
      />
      <IconButton label={t("markRead")} icon={MailOpen} onClick={() => actOn(chosenRows, "read")} />
      <IconButton label={t("markUnread")} icon={Mail} onClick={() => actOn(chosenRows, "unread")} />
      <IconButton label={t("star")} icon={Star} onClick={() => actOn(chosenRows, "star")} />
      {currentView?.kind === "folder" && (
        <Menu>
          <MenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={t("moveTo")} />}>
            <FolderInput aria-hidden="true" />
          </MenuTrigger>
          <MenuContent>
            {(folders.data ?? [])
              .filter((folder) => folder.selectable && folder.id !== currentView.folderId)
              .map((folder) => (
                <MenuItem key={folder.id} onClick={() => actOn(chosenRows, "move", folder.id)}>
                  {folderName(folder)}
                </MenuItem>
              ))}
          </MenuContent>
        </Menu>
      )}
    </div>
  )

  const listBody =
    currentView?.kind === "outbox" && search.trim() === "" ? (
      <OutboxList
        onOpen={(draft) => {
          if (narrow) host.navigate(`/compose/${draft.id}`)
          else setDocked(draft.id)
        }}
      />
    ) : list.isPending && source !== null ? (
      <div className="x:p-3">
        <LoadingRows rows={8} />
      </div>
    ) : list.isError ? (
      <div className="x:p-3">
        <Notice
          tone="danger"
          announce="alert"
          icon={CircleAlert}
          title={t("listFailed")}
          actions={
            <Button size="sm" variant="outline" onClick={() => void list.refetch()}>
              {t("retry")}
            </Button>
          }
        >
          {errorText(list.error, t)}
        </Notice>
      </div>
    ) : rows.length === 0 ? (
      <div className="x:p-6">
        {search.trim() !== "" ? (
          <EmptyState
            icon={SearchX}
            title={t("noResults")}
            description={t("noResultsBody")}
            size="sm"
          />
        ) : (
          <EmptyState
            icon={Inbox}
            title={t("emptyFolder")}
            description={t("emptyFolderBody")}
            size="sm"
          />
        )}
        {currentFolder !== null && !currentFolder.historyComplete && (
          <div className="x:mt-3 x:flex x:justify-center">
            <Button
              variant="outline"
              size="sm"
              disabled={loadingOlder}
              onClick={() => void loadOlder()}
            >
              <History aria-hidden="true" />
              {t("loadOlder")}
            </Button>
          </div>
        )}
      </div>
    ) : (
      <div className="x:flex x:min-h-0 x:flex-1 x:flex-col" data-mail-list>
        <ListPane
          label={title}
          rows={rows}
          selected={selected}
          openKey={openKey}
          activeIndex={Math.min(activeIndex, rows.length - 1)}
          compact={preferences.density === "compact" && !narrow}
          showRecipients={showRecipients}
          loadingMore={list.isFetchingNextPage}
          arrivedAbove={arrivedAbove}
          onArrivedAbove={setArrivedAbove}
          onJumpToTop={() => {
            setArrivedAbove(0)
            listRef.current?.scrollToTop()
          }}
          onCheck={onCheck}
          onOpen={openRow}
          onFocusRow={setActiveIndex}
          onStar={(row) =>
            actOn([row], (row.thread?.flagged ?? row.message.flagged) ? "unstar" : "star")
          }
          onEnd={() => {
            if (list.hasNextPage && !list.isFetchingNextPage) void list.fetchNextPage()
          }}
          listRef={listRef}
          footer={
            !list.hasNextPage &&
            currentFolder !== null &&
            !currentFolder.historyComplete && (
              <div className="x:flex x:justify-center x:p-3">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={loadingOlder}
                  onClick={() => void loadOlder()}
                >
                  <History aria-hidden="true" />
                  {loadingOlder ? t("loadingOlder") : t("loadOlder")}
                </Button>
              </div>
            )
          }
        />
      </div>
    )

  return (
    // The shortcuts are a convenience on top of the buttons; the list and the reader take focus.
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions
    <div ref={root} onKeyDown={onKeyDown} className="x:flex x:min-h-0 x:flex-1 x:bg-surface">
      {!narrow && (
        <aside className="x:flex x:w-60 x:shrink-0 x:flex-col x:border-e x:border-hairline x:bg-canvas">
          {folderPane}
        </aside>
      )}
      {narrow && (
        <Sheet open={foldersOpen} onOpenChange={setFoldersOpen}>
          <SheetContent side="left" className="x:w-72 x:p-0">
            <SheetTitle className="x:sr-only">{t("folders")}</SheetTitle>
            {folderPane}
          </SheetContent>
        </Sheet>
      )}
      {showList && (
        <section
          aria-label={title}
          className={`x:flex x:min-w-0 x:flex-col ${opened !== null || (!narrow && !paneOff) ? "x:w-[24rem] x:shrink-0 x:border-e x:border-hairline x:xl:w-[28rem]" : "x:flex-1"} ${narrow ? "x:w-full x:border-0" : ""}`}
        >
          <div className="x:flex x:shrink-0 x:flex-col x:gap-2 x:border-b x:border-hairline x:p-2">
            <div className="x:flex x:items-center x:gap-1">
              {narrow && (
                <IconButton
                  label={t("folders")}
                  icon={MenuIcon}
                  onClick={() => setFoldersOpen(true)}
                />
              )}
              <h1 className="x:m-0 x:min-w-0 x:flex-1 x:truncate x:px-1 x:text-lg x:font-semibold x:text-fg-strong">
                {title}
              </h1>
              <Menu>
                <MenuTrigger
                  render={<Button variant="ghost" size="icon-sm" aria-label={t("viewOptions")} />}
                >
                  <SlidersHorizontal aria-hidden="true" />
                </MenuTrigger>
                <MenuContent align="end">
                  <MenuGroup>
                    <MenuLabel>{t("listShows")}</MenuLabel>
                    <MenuRadioGroup
                      value={preferences.threads ? "threads" : "messages"}
                      onValueChange={(value) => setPreferences({ threads: value === "threads" })}
                    >
                      <MenuRadioItem value="threads">{t("conversations")}</MenuRadioItem>
                      <MenuRadioItem value="messages">{t("messages")}</MenuRadioItem>
                    </MenuRadioGroup>
                  </MenuGroup>
                  <MenuSeparator />
                  <MenuGroup>
                    <MenuLabel>{t("density")}</MenuLabel>
                    <MenuRadioGroup
                      value={preferences.density}
                      onValueChange={(value) =>
                        setPreferences({ density: value === "compact" ? "compact" : "comfortable" })
                      }
                    >
                      <MenuRadioItem value="comfortable">{t("comfortable")}</MenuRadioItem>
                      <MenuRadioItem value="compact">{t("compact")}</MenuRadioItem>
                    </MenuRadioGroup>
                  </MenuGroup>
                  <MenuSeparator />
                  <MenuGroup>
                    <MenuLabel>{t("readingPane")}</MenuLabel>
                    <MenuRadioGroup
                      value={preferences.pane}
                      onValueChange={(value) =>
                        setPreferences({ pane: value === "off" ? "off" : "right" })
                      }
                    >
                      <MenuRadioItem value="right">{t("paneRight")}</MenuRadioItem>
                      <MenuRadioItem value="off">{t("paneOff")}</MenuRadioItem>
                    </MenuRadioGroup>
                  </MenuGroup>
                </MenuContent>
              </Menu>
            </div>
            <div className="x:flex x:items-center x:gap-1">
              {currentView?.kind !== "outbox" && rows.length > 0 && (
                <div className="x:flex x:size-8 x:shrink-0 x:items-center x:justify-center x:max-md:size-11">
                  <Checkbox
                    checked={allChecked}
                    indeterminate={someChecked}
                    onCheckedChange={(checked) =>
                      setSelected(checked ? new Set(rows.map((row) => row.key)) : new Set())
                    }
                    aria-label={t("selectAll")}
                  />
                </div>
              )}
              <search className="x:min-w-0 x:flex-1">
                <form
                  onSubmit={(event) => {
                    event.preventDefault()
                    setSearch(searchText)
                    setOpened(null)
                  }}
                  className="x:relative x:flex x:items-center"
                >
                  <Search
                    aria-hidden="true"
                    className="x:pointer-events-none x:absolute x:start-2.5 x:size-4 x:text-fg-muted"
                  />
                  <Input
                    ref={searchInput}
                    type="search"
                    aria-label={t("searchMail")}
                    aria-keyshortcuts="/"
                    placeholder={t("searchPlaceholder")}
                    value={searchText}
                    onChange={(event) => {
                      setSearchText(event.target.value)
                      if (event.target.value === "") setSearch("")
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Escape" && searchText !== "") {
                        event.preventDefault()
                        setSearchText("")
                        setSearch("")
                      }
                    }}
                    className="x:ps-8"
                  />
                </form>
              </search>
            </div>
            {bulk}
          </div>
          {listBody}
        </section>
      )}
      {showReader && (
        <section
          aria-label={t("readingPaneLabel")}
          className="x:flex x:min-w-0 x:flex-1 x:flex-col"
        >
          {opened === null ? (
            <div className="x:flex x:flex-1 x:items-center x:justify-center x:p-6">
              <EmptyState
                icon={Mail}
                title={t("nothingOpen")}
                description={t("nothingOpenBody")}
                size="sm"
              />
            </div>
          ) : (
            <Reader
              key={`${opened.kind}:${opened.id}`}
              opened={opened}
              row={openedRow}
              narrowOrFull={narrow || paneOff}
              onBack={closeReader}
              onAct={(row, action, folderId) => actOn([row], action, folderId)}
              onReply={reply}
              onMailto={compose}
            />
          )}
        </section>
      )}
      {docked !== null && !narrow && (
        <DockedComposer
          key={docked}
          draftId={docked}
          onReplaced={setDocked}
          onClose={() => setDocked(null)}
          onQueued={flow.queued}
        />
      )}
      <HelpDialog open={help} onOpenChange={setHelp} />
    </div>
  )
}
