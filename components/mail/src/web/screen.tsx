/**
 * The mail page: its own one-row header (the list's name and count, search, view options and a new
 * message), then the person's accounts and folders, the list and the reading pane beside it on
 * wide screens, edge to edge, one of them at a time below 1100 px or with the reading pane off.
 * The reader and the composer load when first needed. The address holds the account, the
 * folder, the open conversation and the search (`?folder=…&thread=…&q=…`), so
 * Back, a reload and a shared tab land where the person was. Keyboard shortcuts work while the
 * list or a message has focus, never while typing.
 */
import { Button, IconButton } from "@audit/kit/button"
import { Dialog } from "@audit/kit/dialog"
import { ErrorState } from "@audit/kit/empty"
import { SearchField } from "@audit/kit/field"
import { Kbd } from "@audit/kit/kbd"
import { Menu } from "@audit/kit/menu"
import { PageHeader } from "@audit/kit/page"
import { Skeleton } from "@audit/kit/skeleton"
import { Spinner } from "@audit/kit/spinner"
import { Scoped } from "@audit/component-sdk/web/solid"
import {
  Archive,
  CircleAlert,
  Clock,
  File,
  Folder as FolderIcon,
  FolderInput,
  History,
  Inbox,
  Inbox as InboxStack,
  Keyboard,
  Mail,
  MailOpen,
  Menu as MenuIcon,
  OctagonAlert,
  RefreshCw,
  SearchX,
  Send,
  Settings,
  SlidersHorizontal,
  SquarePen,
  Star,
  Trash2,
} from "lucide-solid"
import {
  batch,
  createEffect,
  createMemo,
  createSignal,
  For,
  type JSX,
  lazy,
  on,
  onCleanup,
  Show,
  Suspense,
  untrack,
} from "solid-js"
import { mailActions } from "./actions.ts"
import {
  type ListRow,
  type ListSource,
  draftsQuery,
  foldersQuery,
  keys,
  listQuery,
  send,
  threadQuery,
  unreadQuery,
} from "./api.ts"
import { createInfiniteQuery, createMedia, createQuery, useMail } from "./app.tsx"
import { composeFlow, type StartDraft } from "./compose-flow.ts"
import { relativeTime } from "./format.ts"
import type { TextKey } from "./i18n.ts"
import { MessageList } from "./list.tsx"
import { NARROW_QUERY, preferences, type ViewPreferences } from "./live.ts"
import {
  EDITABLE_TARGET,
  folderDepth,
  folderName,
  folderOrder,
  errorText,
  moveEntries,
  OPERATORS,
  type Opened,
  rowFromThread,
  SHORTCUTS,
} from "./model.ts"
import { OutboxList } from "./outbox.tsx"
import { Quiet } from "./quiet.tsx"
import type { Account, ComposeMode, Folder, FolderRole, MessageAction, Thread } from "./types.ts"

// The reader and the composer are most of Mail's code: the list shows without them.
const reader = () => import("./reader.tsx")
const ReaderToolbar = lazy(() => reader().then((module) => ({ default: module.ReaderToolbar })))
const ReaderBody = lazy(() => reader().then((module) => ({ default: module.ReaderBody })))
const DockedComposer = lazy(() =>
  import("./composer.tsx").then((module) => ({ default: module.DockedComposer })),
)

const ROLE_ICONS: Readonly<Record<FolderRole, typeof Inbox>> = {
  inbox: Inbox,
  sent: Send,
  drafts: File,
  trash: Trash2,
  junk: OctagonAlert,
  archive: Archive,
  all: InboxStack,
  flagged: Star,
}

/** Actions that take the messages out of the list. */
const LEAVES: Readonly<Record<MessageAction, boolean>> = {
  read: false,
  unread: false,
  star: false,
  unstar: false,
  archive: true,
  move: true,
  delete: true,
  spam: true,
  not_spam: true,
}

/** The address's own fields, as the page reads them. */
interface Address {
  readonly account: string | null
  readonly folder: string | null
  /** `inboxes` (every inbox) or `outbox` (drafts and the outbox) instead of a folder. */
  readonly box: "inboxes" | "outbox" | null
  readonly thread: string | null
  readonly message: string | null
  readonly q: string
}

const readAddress = (search: URLSearchParams): Address => {
  const box = search.get("box")
  return {
    account: search.get("account"),
    folder: search.get("folder"),
    box: box === "inboxes" || box === "outbox" ? box : null,
    thread: search.get("thread"),
    message: search.get("message"),
    q: search.get("q") ?? "",
  }
}

/** The view preferences, followed live (they change in the settings panel too). */
const createPreferences = (): (() => ViewPreferences) => {
  const [value, setValue] = createSignal(preferences.get())
  onCleanup(preferences.subscribe(() => setValue(preferences.get())))
  return value
}

const FolderButton = (props: {
  readonly icon: typeof Inbox
  readonly label: string
  /** A second, quieter line: what sets this place apart from a folder of the same kind. */
  readonly hint?: string
  readonly count: number
  readonly countLabel: string
  readonly current: boolean
  readonly depth?: number
  readonly tone?: "danger"
  readonly onClick: () => void
}) => (
  <li>
    {/* oxlint-disable-next-line jsx-a11y/control-has-associated-label -- its text is the folder's name */}
    <button
      type="button"
      class="mail-folder"
      aria-current={props.current ? "page" : undefined}
      style={{ "padding-inline-start": `${8 + (props.depth ?? 0) * 12}px` }}
      onClick={() => props.onClick()}
    >
      <props.icon size={16} aria-hidden="true" />
      <span class="mail-folder-text">
        <span class="mail-folder-name" dir="auto">
          {props.label}
        </span>
        <Show when={props.hint}>{(hint) => <span class="mail-folder-hint">{hint()}</span>}</Show>
      </span>
      <Show when={props.count > 0}>
        <span class="mail-folder-count" data-tone={props.tone}>
          <span aria-hidden="true">{props.count}</span>
          <span class="mail-sr">{props.countLabel}</span>
        </span>
      </Show>
    </button>
  </li>
)

const AccountFolders = (props: {
  readonly account: Account
  readonly folderId: string | null
  readonly onSelect: (accountId: string, folderId: string) => void
}) => {
  const { context, host, t } = useMail()
  const folders = createQuery(context, () => foldersQuery(host, props.account.id))
  const sync = () =>
    void send(host, "POST", `/accounts/${props.account.id}/sync`).then(
      () => host.toast.success(t("syncStarted")),
      () => host.toast.error(t("syncFailed")),
    )
  return (
    <section class="mail-account" aria-label={props.account.email}>
      <div class="mail-account-head">
        <h2 class="mail-account-name" title={props.account.email}>
          {props.account.email}
        </h2>
        <IconButton
          size="sm"
          variant="ghost"
          icon={RefreshCw}
          label={t("syncAccount", { email: props.account.email })}
          onClick={sync}
        />
      </div>
      <Show
        when={props.account.state === "ok"}
        fallback={
          <a
            class="mail-account-problem"
            href={context.href("/accounts")}
            onClick={(event) => {
              event.preventDefault()
              context.navigate("/accounts")
            }}
          >
            <CircleAlert size={14} aria-hidden="true" />
            <span>
              {t(`state_${props.account.state}` satisfies TextKey)} {t("fixAccount")}
            </span>
          </a>
        }
      >
        <Show when={props.account.lastSyncAt}>
          {(at) => (
            <p class="mail-account-sync">
              <Clock size={12} aria-hidden="true" />
              {t("syncedAgo", { when: relativeTime(at(), context.locale) })}
            </p>
          )}
        </Show>
      </Show>
      <Show
        when={folders().data}
        fallback={
          <Show when={folders().isError} fallback={<Skeleton class="x:h-24 x:w-full" />}>
            <p class="mail-muted mail-pad-sm">
              {t("foldersFailed")}{" "}
              <button
                type="button"
                class="mail-text-button"
                onClick={() => void folders().refetch()}
              >
                {t("retry")}
              </button>
            </p>
          </Show>
        }
      >
        {(list) => (
          <ul class="mail-folders">
            <For each={folderOrder(list())}>
              {(folder) => (
                <FolderButton
                  icon={folder.role === null ? FolderIcon : ROLE_ICONS[folder.role]}
                  label={folderName(folder, t)}
                  count={folder.role === "sent" || folder.role === "trash" ? 0 : folder.unread}
                  countLabel={t("unreadCount", { count: folder.unread })}
                  depth={folder.role === null ? folderDepth(folder) : 0}
                  current={props.folderId === folder.id}
                  onClick={() => props.onSelect(props.account.id, folder.id)}
                />
              )}
            </For>
          </ul>
        )}
      </Show>
    </section>
  )
}

/** Every account's folders with unread counts, all inboxes and the outbox. */
const FolderPane = (props: {
  readonly accounts: ReadonlyArray<Account>
  readonly box: "inboxes" | "outbox" | null
  readonly folderId: string | null
  readonly onFolder: (accountId: string, folderId: string) => void
  readonly onBox: (box: "inboxes" | "outbox") => void
  readonly onHelp: () => void
}) => {
  const { context, host, t } = useMail()
  const unread = createQuery(context, () => unreadQuery(host))
  const drafts = createQuery(context, () => draftsQuery(host))
  const troubled = () =>
    (drafts().data ?? []).filter((draft) => draft.state === "failed" || draft.state === "unknown")
      .length
  return (
    <nav class="mail-nav" aria-label={t("folders")}>
      <div class="mail-nav-scroll">
        <ul class="mail-folders">
          <Show when={props.accounts.length > 1}>
            <FolderButton
              icon={InboxStack}
              label={t("allInboxes")}
              count={unread().data ?? 0}
              countLabel={t("unreadCount", { count: unread().data ?? 0 })}
              current={props.box === "inboxes"}
              onClick={() => props.onBox("inboxes")}
            />
          </Show>
          <FolderButton
            icon={Send}
            label={t("outbox")}
            hint={t("outboxHint")}
            count={troubled()}
            countLabel={t("needAttention", { count: troubled() })}
            tone="danger"
            current={props.box === "outbox"}
            onClick={() => props.onBox("outbox")}
          />
        </ul>
        <For each={props.accounts}>
          {(account) => (
            <AccountFolders account={account} folderId={props.folderId} onSelect={props.onFolder} />
          )}
        </For>
      </div>
      <div class="mail-nav-foot">
        <a
          class="mail-nav-link"
          href={context.href("/accounts")}
          onClick={(event) => {
            event.preventDefault()
            context.navigate("/accounts")
          }}
        >
          <Settings size={16} aria-hidden="true" />
          {t("accounts")}
        </a>
        <button
          type="button"
          class="mail-nav-link"
          aria-keyshortcuts="?"
          onClick={() => props.onHelp()}
        >
          <Keyboard size={16} aria-hidden="true" />
          {t("shortcuts")}
        </button>
      </div>
    </nav>
  )
}

/** The keyboard shortcuts and the search operators. */
const HelpDialog = (props: {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
}) => {
  const { t } = useMail()
  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={t("shortcuts")}
      description={t("shortcutsWhere")}
      size="md"
    >
      <Scoped>
        <div class="mail-help">
          <dl class="mail-help-list">
            <For each={SHORTCUTS}>
              {([key, label]) => (
                <div class="mail-help-row">
                  <dt>
                    <Kbd keys={[key]} />
                  </dt>
                  <dd>{t(label)}</dd>
                </div>
              )}
            </For>
          </dl>
          <h3 class="mail-help-title">{t("searchOperators")}</h3>
          <dl class="mail-help-list">
            <For each={OPERATORS}>
              {([example, label]) => (
                <div class="mail-help-row">
                  <dt>
                    <code>{example}</code>
                  </dt>
                  <dd>{t(label)}</dd>
                </div>
              )}
            </For>
          </dl>
        </div>
      </Scoped>
    </Dialog>
  )
}

export const MailScreen = (props: {
  readonly search: URLSearchParams
  /** Shows the list's name as the page's title. */
  readonly setTitle: (title: string) => void
}) => {
  const { context, host, t, accounts } = useMail()
  const client = context.queryClient
  const act = mailActions(host, client, t)
  const narrow = createMedia(NARROW_QUERY)
  // Narrower than this, the folders move into a dialog, then the reading pane takes the list's place.
  const foldersApart = createMedia("(max-width: 1279px)")
  const single = createMedia("(max-width: 1099px)")
  const prefs = createPreferences()
  const address = createMemo(() => readAddress(props.search), undefined, {
    equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  })
  /** A new address: `patch` over the current one; empty values drop out. */
  const go = (patch: Readonly<Record<string, string | null>>, replace = false) => {
    const next = new URLSearchParams(props.search)
    for (const [key, value] of Object.entries(patch)) {
      if (value === null || value === undefined || value === "") next.delete(key)
      else next.set(key, value)
    }
    const text = next.toString()
    context.navigate(text === "" ? "/" : `/?${text}`, { replace })
  }

  const accountList = () => accounts().data?.accounts ?? []
  // The first visit leads to connecting an account.
  createEffect(() => {
    if (accounts().data !== undefined && accountList().length === 0)
      context.navigate("/accounts", { replace: true })
  })
  const accountId = () => {
    const chosen = address().account
    const list = accountList()
    return (list.find((account) => account.id === chosen) ?? list[0])?.id ?? ""
  }
  const folders = createQuery(context, () => foldersQuery(host, accountId()))
  /** Every inbox when there are several accounts, the only account's inbox otherwise. */
  const box = () =>
    address().box ?? (address().folder === null && accountList().length > 1 ? "inboxes" : null)
  const folderId = (): string | null => {
    if (box() !== null) return null
    return address().folder ?? folders().data?.find((folder) => folder.role === "inbox")?.id ?? null
  }
  const currentFolder = (): Folder | null =>
    folders().data?.find((folder) => folder.id === folderId()) ?? null
  const searching = () => address().q.trim() !== ""
  const source = createMemo(
    (): ListSource | null => {
      if (searching()) return { kind: "search", text: address().q.trim(), accountId: null }
      // Nothing chosen: the inbox, every account's. Asked for at once, beside the accounts, not
      // after them and the folders.
      const { account, folder: chosenFolder, box: chosenBox } = address()
      const first =
        account === null && chosenFolder === null && chosenBox === null && prefs().threads
      if (box() === "inboxes" || first) return { kind: "inboxes" }
      const folder = folderId()
      return folder === null ? null : { kind: "folder", folderId: folder, threads: prefs().threads }
    },
    undefined,
    { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  )
  const list = createInfiniteQuery(context, () => listQuery(host, source()))
  // The observer also speaks when only its fetching state changes; the rows follow the data alone.
  const listData = createMemo(() => list.result().data)
  const rows = createMemo(
    (): ReadonlyArray<ListRow> => listData()?.pages.flatMap((page) => page.items) ?? [],
  )

  const [selected, setSelected] = createSignal<ReadonlySet<string>>(new Set())
  const [activeIndex, setActiveIndex] = createSignal(0)
  const [docked, setDocked] = createSignal<string | null>(null)
  const [help, setHelp] = createSignal(false)
  const [foldersOpen, setFoldersOpen] = createSignal(false)
  const [loadingOlder, setLoadingOlder] = createSignal(false)
  const [searchText, setSearchText] = createSignal(untrack(() => address().q))
  let anchor: number | null = null
  let reveal: (index: number) => void = () => {}
  let root: HTMLDivElement | undefined
  // A new folder or search starts at the top with nothing chosen.
  createEffect(
    on(source, () => {
      batch(() => {
        setSelected(new Set<string>())
        setActiveIndex(0)
      })
      anchor = null
    }),
  )
  createEffect(
    on(
      () => address().q,
      (q) => setSearchText(q),
      { defer: true },
    ),
  )

  const opened = createMemo(
    (): Opened | null => {
      const { thread, message } = address()
      if (thread !== null) return { kind: "thread", id: thread, focusId: message }
      if (message !== null) return { kind: "message", id: message, focusId: null }
      return null
    },
    undefined,
    { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  )
  const openKey = () => opened()?.id ?? null
  const openedThread = createQuery(context, () =>
    threadQuery(host, opened()?.kind === "thread" ? (opened()?.id ?? "") : ""),
  )
  /** The open row as the list holds it now, or as its cached conversation says. */
  const openedRow = createMemo((): ListRow | null => {
    const open = opened()
    if (open === null) return null
    const inList = rows().find((row) => row.key === open.id || row.message.id === open.id)
    if (inList !== undefined) return inList
    const thread = openedThread().data
    return thread === undefined ? null : rowFromThread(thread, open.focusId)
  })
  const paneOff = () => prefs().pane === "off"
  const showList = () => opened() === null || (!single() && !paneOff())
  const showReader = () => opened() !== null || (!single() && !paneOff())

  const focusRow = (index: number) =>
    requestAnimationFrame(() =>
      root?.querySelector<HTMLElement>(`[data-row-index="${index}"]`)?.focus(),
    )
  const openRow = (row: ListRow, index: number) => {
    setActiveIndex(index)
    go(
      row.thread === null
        ? { message: row.message.id, thread: null }
        : { thread: row.key, message: null },
    )
    const unread = row.thread === null ? !row.message.seen : row.thread.unreadCount > 0
    if (unread) void act({ action: "read", rows: [row], quiet: true })
  }
  const closeReader = () => {
    go({ thread: null, message: null })
    focusRow(activeIndex())
  }
  /** Acts on rows; when the open one leaves the list, the next one opens. */
  const actOn = (targets: ReadonlyArray<ListRow>, action: MessageAction, folder?: string) => {
    const leaves = LEAVES[action]
    const open = openKey()
    if (
      leaves &&
      open !== null &&
      targets.some((row) => row.key === open || row.message.id === open)
    ) {
      const all = rows()
      const index = all.findIndex((row) => row.key === open)
      const remaining = all.filter((row) => !targets.some((target) => target.key === row.key))
      const next = remaining[Math.min(Math.max(index, 0), remaining.length - 1)]
      if (next === undefined || single() || paneOff()) closeReader()
      else openRow(next, remaining.indexOf(next))
    }
    void act({ action, rows: targets, ...(folder === undefined ? {} : { folderId: folder }) })
    if (leaves) setSelected(new Set<string>())
  }

  const flow = composeFlow(host, client, t, (draftId) => {
    if (narrow()) context.navigate(`/compose/${draftId}`)
    else setDocked(draftId)
  })
  const compose = (input?: Partial<Extract<StartDraft, { accountId: string }>>) => {
    const id = input?.accountId ?? accountId()
    if (id === "") return
    void flow.start({ ...input, accountId: id })
  }
  const reply = (messageId: string, mode: ComposeMode) =>
    void flow.start({ reply: { messageId, mode } })
  // `?compose=1` (the palette's "New message") starts one once the accounts are known.
  createEffect(() => {
    if (props.search.get("compose") !== "1" || accountId() === "") return
    untrack(() => {
      go({ compose: null }, true)
      compose()
    })
  })

  const onCheck = (row: ListRow, index: number, range: boolean) => {
    const current = selected()
    const next = new Set(current)
    if (range && anchor !== null) {
      const adding = !current.has(row.key)
      for (let i = Math.min(anchor, index); i <= Math.max(anchor, index); i++) {
        const key = rows()[i]?.key
        if (key === undefined) continue
        if (adding) next.add(key)
        else next.delete(key)
      }
    } else if (next.has(row.key)) next.delete(row.key)
    else next.add(row.key)
    anchor = index
    setSelected(next)
  }
  const chosenRows = createMemo(() => rows().filter((row) => selected().has(row.key)))

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return
    const target = event.target as HTMLElement
    if (target.closest(EDITABLE_TARGET) !== null) return
    const inReader = target.closest("[data-mail-reader], .mail-frame, [role='toolbar']") !== null
    if (!inReader && target.closest("[data-mail-list]") === null) return
    const all = rows()
    const active = all[activeIndex()]
    const current = inReader ? openedRow() : (active ?? null)
    const chosen = chosenRows()
    const targets = !inReader && chosen.length > 0 ? chosen : current === null ? [] : [current]
    const move = (delta: number) => {
      const index = Math.max(0, Math.min(all.length - 1, activeIndex() + delta))
      const row = all[index]
      if (row === undefined) return
      setActiveIndex(index)
      reveal(index)
      if (inReader) openRow(row, index)
      else focusRow(index)
    }
    const handled = ((): boolean => {
      switch (event.key) {
        case "j":
        case "ArrowDown":
          if (inReader && event.key === "ArrowDown") return false
          move(1)
          return true
        case "k":
        case "ArrowUp":
          if (inReader && event.key === "ArrowUp") return false
          move(-1)
          return true
        case "o":
          if (active !== undefined) openRow(active, activeIndex())
          return active !== undefined
        case "x":
          if (active !== undefined) onCheck(active, activeIndex(), false)
          return active !== undefined
        case "e":
          if (targets.length > 0) actOn(targets, "archive")
          return true
        case "#":
        case "Delete":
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
          const open = opened()
          const id =
            open?.kind === "message"
              ? open.id
              : open !== null
                ? client.getQueryData<Thread>(keys.thread(open.id))?.messages.at(-1)?.id
                : current?.message.id
          if (id === undefined) return true
          reply(id, event.key === "r" ? "reply" : event.key === "a" ? "reply_all" : "forward")
          return true
        }
        case "c":
          compose()
          return true
        case "/":
          root?.querySelector<HTMLInputElement>("input[type='search']")?.focus()
          return true
        case "?":
          setHelp(true)
          return true
        case "Escape":
          if (opened() !== null) closeReader()
          return opened() !== null
        default:
          return false
      }
    })()
    if (handled) event.preventDefault()
  }

  const title = () =>
    searching()
      ? t("searchResults")
      : box() === "inboxes"
        ? t("allInboxes")
        : box() === "outbox"
          ? t("outbox")
          : (() => {
              const folder = currentFolder()
              return folder === null ? t("mail") : folderName(folder, t)
            })()
  createEffect(() => props.setTitle(title()))
  /** How many messages the folder holds, as the server last counted them. */
  const count = () => {
    const total = searching() || box() !== null ? 0 : (currentFolder()?.total ?? 0)
    return total === 0
      ? undefined
      : t("folderTotal", {
          count: total,
          shown: new Intl.NumberFormat(context.locale).format(total),
        })
  }
  const allChecked = () => rows().length > 0 && chosenRows().length === rows().length
  const showRecipients = () =>
    currentFolder()?.role === "sent" || currentFolder()?.role === "drafts"
  const historyIncomplete = () => {
    const folder = currentFolder()
    return !searching() && folder !== null && !folder.historyComplete
  }
  const loadOlder = async () => {
    const folder = currentFolder()
    if (folder === null) return
    setLoadingOlder(true)
    try {
      await send(host, "POST", `/folders/${folder.id}/older`, {})
      await list.result().refetch()
    } catch {
      host.toast.error(t("olderFailed"))
    } finally {
      setLoadingOlder(false)
    }
  }
  const olderButton = () => (
    <Show when={historyIncomplete()}>
      <div class="mail-older">
        <Button
          variant="secondary"
          size="sm"
          icon={History}
          loading={loadingOlder()}
          onClick={() => void loadOlder()}
        >
          {loadingOlder() ? t("loadingOlder") : t("loadOlder")}
        </Button>
      </div>
    </Show>
  )
  const selectFolder = (account: string, folder: string) => {
    setFoldersOpen(false)
    setSearchText("")
    go({ account, folder, box: null, thread: null, message: null, q: null })
  }
  const selectBox = (next: "inboxes" | "outbox") => {
    setFoldersOpen(false)
    setSearchText("")
    go({ box: next, folder: null, thread: null, message: null, q: null })
  }

  const folderPane = () => (
    <FolderPane
      accounts={accountList()}
      box={box()}
      folderId={folderId()}
      onFolder={selectFolder}
      onBox={selectBox}
      onHelp={() => {
        setFoldersOpen(false)
        setHelp(true)
      }}
    />
  )

  const viewMenu = () => (
    <Menu
      placement="bottom-end"
      entries={[
        {
          type: "group",
          label: t("listShows"),
          entries: [
            {
              type: "radio",
              value: prefs().threads ? "threads" : "messages",
              options: [
                { value: "threads", label: t("conversations") },
                { value: "messages", label: t("messages") },
              ],
              onChange: (value) => preferences.update({ threads: value === "threads" }),
            },
          ],
        },
        { type: "separator" },
        {
          type: "group",
          label: t("density"),
          entries: [
            {
              type: "radio",
              value: prefs().density,
              options: [
                { value: "comfortable", label: t("comfortable") },
                { value: "compact", label: t("compact") },
              ],
              onChange: (value) =>
                preferences.update({ density: value === "compact" ? "compact" : "comfortable" }),
            },
          ],
        },
        { type: "separator" },
        {
          type: "group",
          label: t("readingPane"),
          entries: [
            {
              type: "radio",
              value: prefs().pane,
              options: [
                { value: "right", label: t("paneRight") },
                { value: "off", label: t("paneOff") },
              ],
              onChange: (value) => preferences.update({ pane: value === "off" ? "off" : "right" }),
            },
          ],
        },
      ]}
      trigger={(trigger) => (
        <IconButton
          {...trigger}
          variant="ghost"
          icon={SlidersHorizontal}
          label={t("viewOptions")}
        />
      )}
    />
  )

  const bulk = () => (
    <Show when={chosenRows().length > 0}>
      <div class="mail-bulk" role="toolbar" aria-label={t("selectionActions")}>
        <span class="mail-bulk-count" aria-live="polite">
          {t("selectedCount", { count: chosenRows().length })}
        </span>
        <IconButton
          size="sm"
          variant="ghost"
          icon={Archive}
          label={t("archive")}
          shortcut="e"
          onClick={() => actOn(chosenRows(), "archive")}
        />
        <IconButton
          size="sm"
          variant="ghost"
          icon={Trash2}
          label={t("delete")}
          shortcut="#"
          onClick={() => actOn(chosenRows(), "delete")}
        />
        <IconButton
          size="sm"
          variant="ghost"
          icon={MailOpen}
          label={t("markRead")}
          onClick={() => actOn(chosenRows(), "read")}
        />
        <IconButton
          size="sm"
          variant="ghost"
          icon={Mail}
          label={t("markUnread")}
          onClick={() => actOn(chosenRows(), "unread")}
        />
        <IconButton
          size="sm"
          variant="ghost"
          icon={Star}
          label={t("star")}
          onClick={() => actOn(chosenRows(), "star")}
        />
        <Show when={folderId()}>
          {(from) => (
            <Menu
              entries={moveEntries(folders().data ?? [], from(), t, (to) =>
                actOn(chosenRows(), "move", to),
              )}
              trigger={(trigger) => (
                <IconButton
                  {...trigger}
                  size="sm"
                  variant="ghost"
                  icon={FolderInput}
                  label={t("moveTo")}
                />
              )}
            />
          )}
        </Show>
      </div>
    </Show>
  )

  const listBody = (): JSX.Element => (
    <Show
      when={!(box() === "outbox" && !searching())}
      fallback={
        <OutboxList
          onOpen={(draft) => {
            if (narrow()) context.navigate(`/compose/${draft.id}`)
            else setDocked(draft.id)
          }}
        />
      }
    >
      <Show
        when={list.result().data !== undefined || source() === null}
        fallback={
          <Show
            when={list.result().isError}
            fallback={
              <div class="mail-pad" aria-busy="true">
                <span class="mail-sr">{t("loading")}</span>
                <For each={[0, 1, 2, 3, 4, 5]}>
                  {() => <Skeleton class="x:mb-3 x:h-12 x:w-full" />}
                </For>
              </div>
            }
          >
            <div class="mail-pad">
              <ErrorState
                size="sm"
                title={t("listFailed")}
                description={errorText(list.result().error, t)}
                onRetry={() => void list.result().refetch()}
              />
            </div>
          </Show>
        }
      >
        <Show
          when={rows().length > 0}
          fallback={
            <div class="mail-pad">
              <Show
                when={searching()}
                fallback={
                  <Quiet icon={Inbox} title={t("emptyFolder")} text={t("emptyFolderBody")} />
                }
              >
                <Quiet icon={SearchX} title={t("noResults")} text={t("noResultsBody")} />
              </Show>
              {olderButton()}
            </div>
          }
        >
          <MessageList
            label={title()}
            rows={rows()}
            selected={selected()}
            openKey={openKey()}
            activeIndex={Math.min(activeIndex(), rows().length - 1)}
            compact={prefs().density === "compact" && !narrow()}
            showRecipients={showRecipients()}
            onCheck={onCheck}
            onOpen={openRow}
            onFocusRow={setActiveIndex}
            onStar={(row) =>
              actOn([row], (row.thread?.flagged ?? row.message.flagged) ? "unstar" : "star")
            }
            onEnd={() => {
              const result = list.result()
              if (result.hasNextPage && !result.isFetchingNextPage)
                void list.observer.fetchNextPage()
            }}
            onReady={(next) => (reveal = next)}
            footer={
              <>
                <Show when={list.result().isFetchingNextPage}>
                  <output class="mail-more-loading">
                    <Spinner size={14} />
                    {t("loadingMore")}
                  </output>
                </Show>
                <Show when={!list.result().hasNextPage}>{olderButton()}</Show>
              </>
            }
          />
        </Show>
      </Show>
    </Show>
  )

  return (
    <Show
      when={accounts().data}
      fallback={
        <Show when={accounts().isError} fallback={<Skeleton class="x:h-96 x:w-full" />}>
          <ErrorState
            title={t("mailFailed")}
            description={errorText(accounts().error, t)}
            onRetry={() => void accounts().refetch()}
          />
        </Show>
      }
    >
      {/* The shortcuts sit on top of the buttons; the list and the reader take focus. */}
      {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions */}
      <div
        ref={(node) => (root = node)}
        class="mail-page"
        data-narrow={narrow() || undefined}
        data-open={opened() !== null || undefined}
        onKeyDown={onKeyDown}
      >
        <PageHeader
          size="compact"
          phoneTitle={false}
          class="mail-head"
          title={title()}
          count={count()}
          toolbar={
            <div class="mail-head-tools">
              <Show when={foldersApart()}>
                <IconButton
                  variant="ghost"
                  icon={MenuIcon}
                  label={t("folders")}
                  onClick={() => setFoldersOpen(true)}
                />
              </Show>
              <search class="mail-search">
                <form
                  onSubmit={(event) => {
                    event.preventDefault()
                    go({ q: searchText().trim(), thread: null, message: null })
                  }}
                >
                  <SearchField
                    aria-label={t("searchMail")}
                    aria-keyshortcuts="/"
                    placeholder={t("searchPlaceholder")}
                    shortcut="/"
                    value={searchText()}
                    onValueChange={(value) => {
                      setSearchText(value)
                      if (value === "" && searching()) go({ q: null })
                    }}
                  />
                </form>
              </search>
              {/* A phone has one row for all of it: the actions come along, as icons. */}
              <Show when={narrow()}>
                {viewMenu()}
                <IconButton
                  variant="primary"
                  icon={SquarePen}
                  label={t("compose")}
                  aria-keyshortcuts="c"
                  onClick={() => compose()}
                />
              </Show>
            </div>
          }
          actions={
            <Show when={!narrow()}>
              {viewMenu()}
              <Button
                variant="primary"
                icon={SquarePen}
                aria-keyshortcuts="c"
                onClick={() => compose()}
              >
                {t("compose")}
              </Button>
            </Show>
          }
        />
        <div class="mail-screen">
          <Show when={!foldersApart()}>
            <aside class="mail-aside">{folderPane()}</aside>
          </Show>
          <Show when={foldersApart()}>
            <Dialog open={foldersOpen()} onOpenChange={setFoldersOpen} title={t("folders")}>
              <Scoped>{folderPane()}</Scoped>
            </Dialog>
          </Show>
          <Show when={showList()}>
            <section
              class="mail-list-pane"
              data-alone={!showReader() || undefined}
              aria-label={title()}
            >
              {/* On a phone the head shows only while a selection is made: rows have their boxes. */}
              <Show
                when={
                  box() !== "outbox" && rows().length > 0 && (!narrow() || chosenRows().length > 0)
                }
              >
                <div class="mail-list-head">
                  <div class="mail-list-tools">
                    <label class="mail-row-check mail-select-all">
                      <input
                        type="checkbox"
                        aria-label={t("selectAll")}
                        checked={allChecked()}
                        ref={(element) =>
                          createEffect(
                            () =>
                              (element.indeterminate = chosenRows().length > 0 && !allChecked()),
                          )
                        }
                        onChange={(event) =>
                          setSelected(
                            event.currentTarget.checked
                              ? new Set(rows().map((row) => row.key))
                              : new Set<string>(),
                          )
                        }
                      />
                    </label>
                    <Show
                      when={chosenRows().length > 0}
                      fallback={
                        <span class="mail-list-hint" aria-hidden="true">
                          {t("selectAll")}
                        </span>
                      }
                    >
                      {bulk()}
                    </Show>
                  </div>
                </div>
              </Show>
              {listBody()}
            </section>
          </Show>
          <Show when={showReader()}>
            <section class="mail-reader" aria-label={t("readingPaneLabel")}>
              <Show
                when={opened()}
                keyed
                fallback={
                  <div class="mail-reader-empty">
                    <Quiet icon={Mail} title={t("nothingOpen")} text={t("nothingOpenBody")} />
                  </div>
                }
              >
                {(open) => (
                  <Suspense
                    fallback={
                      <div class="mail-pad" aria-busy="true">
                        <span class="mail-sr">{t("loading")}</span>
                        <Skeleton class="x:mb-4 x:h-8 x:w-2/3" />
                        <Skeleton class="x:h-40 x:w-full" />
                      </div>
                    }
                  >
                    <Show when={openedRow()}>
                      {(row) => (
                        <ReaderToolbar
                          row={row()}
                          narrow={narrow()}
                          onBack={single() || paneOff() ? closeReader : null}
                          onAct={(action, folder) => actOn([row()], action, folder)}
                          onReply={(mode) => {
                            const id =
                              open.kind === "message"
                                ? open.id
                                : (client
                                    .getQueryData<Thread>(keys.thread(open.id))
                                    ?.messages.at(-1)?.id ?? row().message.id)
                            reply(id, mode)
                          }}
                        />
                      )}
                    </Show>
                    <ReaderBody
                      opened={open}
                      commands={{ onReply: reply, onMailto: (link) => compose(link) }}
                    />
                  </Suspense>
                )}
              </Show>
            </section>
          </Show>
          <Show when={!narrow() && docked()} keyed>
            {(draftId) => (
              <Suspense>
                <DockedComposer
                  draftId={draftId}
                  onReplaced={setDocked}
                  onClose={() => setDocked(null)}
                  onQueued={flow.queued}
                  onFull={() => context.navigate(`/compose/${draftId}`)}
                />
              </Suspense>
            )}
          </Show>
        </div>
        <HelpDialog open={help()} onOpenChange={setHelp} />
      </div>
    </Show>
  )
}
