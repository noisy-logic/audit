/**
 * The reading pane: a conversation with older messages folded, or one message, under a toolbar of
 * what can be done with it. A message's body is the server's sanitised document in the sandboxed
 * frame of `frame.ts`; pictures from the internet stay out until the reader allows them.
 */
import { Scoped } from "@audit/component-sdk/web/solid"
import { Button, IconButton } from "@audit/kit/button"
import { Dialog } from "@audit/kit/dialog"
import { ErrorState } from "@audit/kit/empty"
import { Menu, type MenuEntry } from "@audit/kit/menu"
import { Skeleton } from "@audit/kit/skeleton"
import {
  Archive,
  ArrowLeft,
  ChevronDown,
  Download,
  Ellipsis,
  ExternalLink,
  Eye,
  FileText,
  FolderInput,
  Forward,
  ImageOff,
  Mail,
  MailOpen,
  OctagonAlert,
  Reply,
  ReplyAll,
  Star,
  Trash2,
  TriangleAlert,
} from "lucide-solid"
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  type JSX,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js"
import { foldersQuery, keys, type ListRow, messageQuery, send, threadQuery } from "./api.ts"
import { createQuery, useMail } from "./app.tsx"
import { mailActions } from "./actions.ts"
import {
  fileSize,
  fullAddress,
  fullDate,
  initialOf,
  listDate,
  type MailtoLink,
  nameOf,
} from "./format.ts"
import {
  documentUrl,
  type LinkInfo,
  MIN_HEIGHT,
  SANDBOX,
  showQuotes,
  styleDocument,
  UNREADABLE_HEIGHT,
  watchDocument,
} from "./frame.ts"
import type { Translate } from "./i18n.ts"
import { errorText, folderName } from "./model.ts"
import type {
  Attachment,
  ComposeMode,
  Folder,
  Mailbox,
  Message,
  MessageAction,
  MessageSummary,
} from "./types.ts"

/** Image types a browser shows in an `<img>` without running anything. */
const PREVIEWABLE = /^image\/(png|jpeg|gif|webp|avif|bmp)$/

export interface ReaderCommands {
  readonly onReply: (messageId: string, mode: ComposeMode) => void
  readonly onMailto: (link: MailtoLink) => void
}

/** What the pane shows: a conversation (scrolled to `focusId`) or a single message. */
export interface Opened {
  readonly kind: "thread" | "message"
  readonly id: string
  readonly focusId: string | null
}

/** The theme shown now, followed live. */
const createDark = (): (() => boolean) => {
  const { context } = useMail()
  const [dark, setDark] = createSignal(context.theme.get() === "dark")
  onCleanup(context.theme.subscribe(() => setDark(context.theme.get() === "dark")))
  return dark
}

/** The message's body: its document in the sandboxed frame, quotes folded, links explained. */
const MessageFrame = (props: {
  readonly messageId: string
  readonly images: boolean
  readonly onMailto: (link: MailtoLink) => void
}) => {
  const { host, t } = useMail()
  const dark = createDark()
  let frame: HTMLIFrameElement | undefined
  const [height, setHeight] = createSignal(MIN_HEIGHT * 3)
  const [link, setLink] = createSignal<LinkInfo | null>(null)
  const [quotes, setQuotes] = createSignal(0)
  const [quotesShown, setQuotesShown] = createSignal(false)
  const [original, setOriginal] = createSignal(false)
  let stop: (() => void) | null = null
  const loaded = () => {
    stop?.()
    stop = null
    if (frame === undefined) return
    const watching = watchDocument(frame, {
      onHeight: setHeight,
      onLink: setLink,
      onMailto: props.onMailto,
      onQuotes: setQuotes,
      quotesShown: quotesShown(),
      dark: dark() && !original(),
    })
    if (watching === null) setHeight(UNREADABLE_HEIGHT)
    stop = watching
  }
  onCleanup(() => stop?.())
  createEffect(
    on(
      () => dark() && !original(),
      (darkened) => {
        const doc = frame?.contentDocument
        if (doc?.body != null) styleDocument(doc, frame ?? null, darkened)
      },
      { defer: true },
    ),
  )
  createEffect(
    on(
      quotesShown,
      (shown) => {
        const doc = frame?.contentDocument
        if (doc?.body != null) showQuotes(doc, shown)
      },
      { defer: true },
    ),
  )
  return (
    <div class="mail-body">
      <iframe
        ref={(node) => (frame = node)}
        src={documentUrl(host, props.messageId, props.images)}
        title={t("messageBody")}
        sandbox={SANDBOX}
        referrerPolicy="no-referrer"
        class="mail-frame"
        style={{ height: `${height()}px` }}
        onLoad={loaded}
      />
      <Show when={quotes() > 0 || dark()}>
        <div class="mail-body-tools">
          <Show when={quotes() > 0}>
            <Button
              size="sm"
              variant="secondary"
              icon={Ellipsis}
              aria-expanded={quotesShown()}
              onClick={() => setQuotesShown((shown) => !shown)}
            >
              {quotesShown() ? t("hideQuoted") : t("showQuoted")}
            </Button>
          </Show>
          <Show when={dark()}>
            <Button
              size="sm"
              variant="ghost"
              aria-pressed={original()}
              onClick={() => setOriginal((value) => !value)}
            >
              {t("originalColours")}
            </Button>
          </Show>
        </div>
      </Show>
      <Show when={link()}>
        {(shown) => (
          <p class="mail-link-status" data-misleading={shown().misleading || undefined}>
            <Show
              when={shown().misleading}
              fallback={<ExternalLink size={14} aria-hidden="true" />}
            >
              <TriangleAlert size={14} aria-hidden="true" />
            </Show>
            <span>
              {shown().misleading ? t("linkMisleading", { href: shown().href }) : shown().href}
            </span>
          </p>
        )}
      </Show>
    </div>
  )
}

const Attachments = (props: {
  readonly message: Message
  readonly files: ReadonlyArray<Attachment>
}) => {
  const { context, host, t } = useMail()
  const [preview, setPreview] = createSignal<Attachment | null>(null)
  const url = (attachment: Attachment) =>
    host.apiUrl(`/messages/${props.message.id}/attachments/${attachment.id}`)
  return (
    <section class="mail-files" aria-label={t("attachments")}>
      <h4 class="mail-files-title">{t("attachmentCount", { count: props.files.length })}</h4>
      <ul class="mail-files-list">
        <For each={props.files}>
          {(file) => (
            <li class="mail-file">
              <FileText size={16} aria-hidden="true" />
              <span class="mail-file-name" dir="auto" title={file.filename}>
                {file.filename || t("untitledFile")}
              </span>
              <span class="mail-muted">{fileSize(file.size, context.locale)}</span>
              <Show when={PREVIEWABLE.test(file.mimeType)}>
                <IconButton
                  size="sm"
                  variant="ghost"
                  icon={Eye}
                  label={t("previewFile", { name: file.filename })}
                  onClick={() => setPreview(file)}
                />
              </Show>
              <a
                class="mail-icon-link"
                href={url(file)}
                download={file.filename}
                aria-label={t("downloadFile", { name: file.filename })}
              >
                <Download size={16} aria-hidden="true" />
              </a>
            </li>
          )}
        </For>
      </ul>
      <Dialog
        open={preview() !== null}
        onOpenChange={(open) => open || setPreview(null)}
        title={preview()?.filename ?? ""}
        size="lg"
      >
        <Show when={preview()}>
          {(file) => (
            <Scoped>
              <img
                class="mail-preview"
                src={url(file())}
                alt={file().filename}
                referrerPolicy="no-referrer"
              />
            </Scoped>
          )}
        </Show>
      </Dialog>
    </section>
  )
}

/** Pictures from the internet are hidden: load them once, or always for a verified sender. */
const ImagesNotice = (props: { readonly message: Message; readonly onLoad: () => void }) => {
  const { context, host, t } = useMail()
  const always = async () => {
    try {
      await send(host, "POST", `/messages/${props.message.id}/sender-images`)
      await context.queryClient.invalidateQueries({ queryKey: keys.messages })
      host.toast.success(t("imagesAlwaysSaved", { address: props.message.sender.address }))
      props.onLoad()
    } catch {
      host.toast.error(t("imagesAlwaysFailed"))
    }
  }
  return (
    <output class="mail-notice">
      <ImageOff size={16} aria-hidden="true" />
      <div class="mail-notice-text">
        <p class="mail-notice-title">{t("imagesBlocked")}</p>
        <p class="mail-muted">{t("imagesBlockedWhy")}</p>
        <div class="mail-notice-actions">
          <Button size="sm" variant="secondary" onClick={() => props.onLoad()}>
            {t("loadImages")}
          </Button>
          <Show when={props.message.sender.verified}>
            <Button size="sm" variant="ghost" onClick={() => void always()}>
              {t("imagesAlways", { address: props.message.sender.address })}
            </Button>
          </Show>
        </div>
      </div>
    </output>
  )
}

const addresses = (list: ReadonlyArray<Mailbox>) => list.map(fullAddress).join(", ")

const Details = (props: { readonly message: Message; readonly id: string }) => {
  const { context, t } = useMail()
  const rows = (): ReadonlyArray<readonly [string, string]> => {
    const message = props.message
    const sent = new Date(message.date).getTime()
    const received = new Date(message.receivedAt).getTime()
    return [
      [t("from"), fullAddress(message.from)],
      ...(message.replyTo.length > 0 ? [[t("replyTo"), addresses(message.replyTo)] as const] : []),
      [t("to"), addresses(message.to)],
      ...(message.cc.length > 0 ? [[t("cc"), addresses(message.cc)] as const] : []),
      ...(message.bcc.length > 0 ? [[t("bcc"), addresses(message.bcc)] as const] : []),
      [t("received"), fullDate(message.receivedAt, context.locale, context.timeZone)],
      // The sender's own Date header, when it says something else than when the mail arrived.
      ...(Math.abs(sent - received) >= 60_000
        ? [[t("date"), fullDate(message.date, context.locale, context.timeZone)] as const]
        : []),
      [t("subject"), message.subject || t("noSubject")],
    ]
  }
  return (
    <dl id={props.id} class="mail-details">
      <For each={rows()}>
        {([term, value]) => (
          <div class="mail-details-row">
            <dt>{term}</dt>
            <dd dir="auto">{value}</dd>
          </div>
        )}
      </For>
    </dl>
  )
}

/** A message: who wrote it and to whom, its body and its attachments. */
export const MessageView = (props: {
  readonly id: string
  readonly commands: ReaderCommands
  /** 2 for a message on its own, 3 inside a conversation. */
  readonly level: 2 | 3
}) => {
  const { context, host, t } = useMail()
  const act = mailActions(host, context.queryClient, t)
  const [images, setImages] = createSignal(false)
  const [details, setDetails] = createSignal(false)
  const id = createUniqueId()
  const query = createQuery(context, () => messageQuery(host, props.id, images()))
  let markedRead: string | null = null
  // Opening marks it read once; marking it unread while it stays open is left alone.
  createEffect(() => {
    const message = query().data
    if (message === undefined || markedRead === message.id) return
    markedRead = message.id
    if (!message.seen)
      void act({
        action: "read",
        messages: [{ id: message.id, folderId: message.folderId }],
        quiet: true,
      })
  })
  return (
    <Show
      when={query().data}
      fallback={
        <Show
          when={query().isError}
          fallback={
            <div class="mail-loading" aria-busy="true">
              <span class="mail-sr">{t("loadingMessage")}</span>
              <Skeleton class="x:h-10 x:w-1/2" />
              <Skeleton class="x:h-32 x:w-full" />
            </div>
          }
        >
          <ErrorState
            size="sm"
            title={t("messageFailed")}
            description={errorText(query().error, t)}
            onRetry={() => void query().refetch()}
          />
        </Show>
      }
    >
      {(message) => {
        const recipients = () => [...message().to, ...message().cc]
        const files = () => message().attachments.filter((attachment) => !attachment.inline)
        const named = () => message().from.name !== undefined && message().from.name !== ""
        return (
          <article class="mail-message" aria-labelledby={`${id}-from`}>
            <header class="mail-message-head">
              <span class="mail-avatar" aria-hidden="true">
                {initialOf(message().from)}
              </span>
              <div class="mail-message-who">
                <Show
                  when={props.level === 2}
                  fallback={
                    <h3 id={`${id}-from`} class="mail-from">
                      <span dir="auto">{nameOf(message().from)}</span>
                      <Show when={named()}>
                        <span class="mail-muted mail-from-address">{message().from.address}</span>
                      </Show>
                    </h3>
                  }
                >
                  <h2 id={`${id}-from`} class="mail-from">
                    <span dir="auto">{nameOf(message().from)}</span>
                    <Show when={named()}>
                      <span class="mail-muted mail-from-address">{message().from.address}</span>
                    </Show>
                  </h2>
                </Show>
                <p class="mail-to">
                  <span class="mail-to-names" dir="auto">
                    {t("toNames", {
                      names: recipients().map(nameOf).join(", ") || t("noRecipients"),
                    })}
                  </span>
                  <IconButton
                    size="xs"
                    variant="ghost"
                    icon={ChevronDown}
                    label={t("details")}
                    aria-expanded={details()}
                    aria-controls={`${id}-details`}
                    onClick={() => setDetails((open) => !open)}
                  />
                </p>
              </div>
              <div class="mail-message-end">
                <time
                  class="mail-muted"
                  dateTime={message().receivedAt}
                  title={fullDate(message().receivedAt, context.locale, context.timeZone)}
                >
                  {listDate(message().receivedAt, context.locale, context.timeZone)}
                </time>
                <IconButton
                  size="sm"
                  variant="ghost"
                  icon={Reply}
                  label={t("reply")}
                  onClick={() => props.commands.onReply(message().id, "reply")}
                />
                <Menu
                  placement="bottom-end"
                  entries={[
                    {
                      label: t("replyAll"),
                      icon: ReplyAll,
                      onSelect: () => props.commands.onReply(message().id, "reply_all"),
                    },
                    {
                      label: t("forward"),
                      icon: Forward,
                      onSelect: () => props.commands.onReply(message().id, "forward"),
                    },
                  ]}
                  trigger={(trigger) => (
                    <IconButton
                      {...trigger}
                      size="sm"
                      variant="ghost"
                      icon={ChevronDown}
                      label={t("moreReplies")}
                    />
                  )}
                />
              </div>
            </header>
            <Show when={details()}>
              <Details message={message()} id={`${id}-details`} />
            </Show>
            <Show when={message().remoteImages > 0 && !message().imagesAllowed}>
              <ImagesNotice message={message()} onLoad={() => setImages(true)} />
            </Show>
            <Show
              when={message().document !== null}
              fallback={
                <div class="mail-notice">
                  <Mail size={16} aria-hidden="true" />
                  <div class="mail-notice-text">
                    <p class="mail-notice-title">{t("noBody")}</p>
                    <p class="mail-muted">
                      {message().bodyAvailable ? t("noBodyEmpty") : t("noBodyWhy")}
                    </p>
                  </div>
                </div>
              }
            >
              <MessageFrame
                messageId={message().id}
                images={message().imagesAllowed}
                onMailto={props.commands.onMailto}
              />
            </Show>
            <Show when={files().length > 0}>
              <Attachments message={message()} files={files()} />
            </Show>
          </article>
        )
      }}
    </Show>
  )
}

const Collapsed = (props: { readonly message: MessageSummary; readonly onExpand: () => void }) => {
  const { context, t } = useMail()
  return (
    <button
      type="button"
      class="mail-collapsed"
      aria-expanded={false}
      onClick={() => props.onExpand()}
    >
      <span class="mail-avatar mail-avatar-small" aria-hidden="true">
        {initialOf(props.message.from)}
      </span>
      <span class="mail-collapsed-name" dir="auto" data-unread={!props.message.seen || undefined}>
        {nameOf(props.message.from)}
      </span>
      <span class="mail-collapsed-snippet" dir="auto">
        {props.message.snippet}
      </span>
      <time class="mail-muted" dateTime={props.message.receivedAt}>
        {listDate(props.message.receivedAt, context.locale, context.timeZone)}
      </time>
      <Show when={!props.message.seen}>
        <span class="mail-sr">{t("unread")}</span>
      </Show>
    </button>
  )
}

/**
 * A conversation: older messages folded into one line each; the unread ones, the newest and
 * `focusId` open. A run of more than four folded messages shows as one "n more" line.
 */
export const ThreadView = (props: {
  readonly threadId: string
  readonly focusId: string | null
  readonly commands: ReaderCommands
}) => {
  const { context, host, t } = useMail()
  const query = createQuery(context, () => threadQuery(host, props.threadId))
  // Chosen once, when the conversation first loads: reading it must not fold what was unread.
  const [expanded, setExpanded] = createSignal<ReadonlySet<string> | null>(null)
  const [showAll, setShowAll] = createSignal(false)
  createEffect(() => {
    const messages = query().data?.messages
    if (messages === undefined || expanded() !== null) return
    setExpanded(
      new Set(
        messages
          .filter(
            (message, index) =>
              !message.seen || index === messages.length - 1 || message.id === props.focusId,
          )
          .map((message) => message.id),
      ),
    )
  })
  /** The messages in order, a long run of folded ones in the middle as one entry. */
  const entries = createMemo((): ReadonlyArray<MessageSummary | { readonly hidden: number }> => {
    const messages = query().data?.messages ?? []
    const open = expanded() ?? new Set<string>()
    if (showAll()) return messages
    const firstOpen = messages.findIndex((message, index) => index > 0 && open.has(message.id))
    const end = firstOpen === -1 ? messages.length - 1 : firstOpen
    const folded = messages.slice(1, end).filter((message) => !open.has(message.id)).length
    if (folded <= 4 || messages.slice(1, end).some((message) => open.has(message.id)))
      return messages
    return [messages[0]!, { hidden: end - 1 }, ...messages.slice(end)]
  })
  let focused: HTMLLIElement | undefined
  createEffect(
    on(
      () => query().data,
      (data) => {
        if (data !== undefined && props.focusId !== null)
          queueMicrotask(() => focused?.scrollIntoView({ block: "start" }))
      },
    ),
  )
  return (
    <Show
      when={query().data}
      fallback={
        <Show
          when={query().isError}
          fallback={
            <div class="mail-loading" aria-busy="true">
              <span class="mail-sr">{t("loadingMessage")}</span>
              <Skeleton class="x:h-8 x:w-2/3" />
              <Skeleton class="x:h-32 x:w-full" />
            </div>
          }
        >
          <ErrorState
            size="sm"
            title={t("messageFailed")}
            description={errorText(query().error, t)}
            onRetry={() => void query().refetch()}
          />
        </Show>
      }
    >
      {(thread) => (
        <div class="mail-thread">
          <h2 class="mail-thread-subject" dir="auto">
            {thread().messages[0]?.subject || t("noSubject")}
          </h2>
          <ol class="mail-thread-list" aria-label={t("conversation")}>
            <For each={entries()}>
              {(entry) =>
                "hidden" in entry ? (
                  <li class="mail-thread-item">
                    <button type="button" class="mail-more" onClick={() => setShowAll(true)}>
                      {t("messagesInThread", { count: entry.hidden })}
                    </button>
                  </li>
                ) : (
                  <li
                    class="mail-thread-item"
                    ref={(element) => {
                      if (entry.id === props.focusId) focused = element
                    }}
                  >
                    <Show
                      when={(expanded() ?? new Set()).has(entry.id)}
                      fallback={
                        <Collapsed
                          message={entry}
                          onExpand={() => setExpanded(new Set([...(expanded() ?? []), entry.id]))}
                        />
                      }
                    >
                      <MessageView id={entry.id} commands={props.commands} level={3} />
                    </Show>
                  </li>
                )
              }
            </For>
          </ol>
        </div>
      )}
    </Show>
  )
}

/** The folders a message can move to, as menu entries. */
export const moveEntries = (
  folders: ReadonlyArray<Folder>,
  from: string,
  t: Translate,
  run: (folderId: string) => void,
): ReadonlyArray<MenuEntry> =>
  folders
    .filter((folder) => folder.selectable && folder.id !== from)
    .map((folder) => ({ label: folderName(folder, t), onSelect: () => run(folder.id) }))

/** Actions on what the pane shows; on a phone the rarer ones sit in one menu. */
export const ReaderToolbar = (props: {
  readonly row: ListRow
  readonly narrow: boolean
  readonly onBack: (() => void) | null
  readonly onAct: (action: MessageAction, folderId?: string) => void
  readonly onReply: (mode: ComposeMode) => void
}) => {
  const { context, host, t } = useMail()
  const folders = createQuery(context, () => foldersQuery(host, props.row.message.accountId))
  const role = () =>
    folders().data?.find((folder) => folder.id === props.row.message.folderId)?.role ?? null
  const flagged = () => props.row.thread?.flagged ?? props.row.message.flagged
  const seen = () =>
    props.row.thread === null ? props.row.message.seen : props.row.thread.unreadCount === 0
  const archivable = () => role() !== "archive" && role() !== "all"
  const moves = () =>
    moveEntries(folders().data ?? [], props.row.message.folderId, t, (folderId) =>
      props.onAct("move", folderId),
    )
  const spam = () => (role() === "junk" ? "not_spam" : "spam")
  return (
    <div class="mail-toolbar" role="toolbar" aria-label={t("messageActions")}>
      <Show when={props.onBack}>
        {(back) => (
          <IconButton
            variant="ghost"
            icon={ArrowLeft}
            label={t("backToList")}
            onClick={() => back()()}
          />
        )}
      </Show>
      <Show when={archivable()}>
        <IconButton
          variant="ghost"
          icon={Archive}
          label={t("archive")}
          shortcut="e"
          onClick={() => props.onAct("archive")}
        />
      </Show>
      <IconButton
        variant="ghost"
        icon={Trash2}
        label={t("delete")}
        shortcut="#"
        onClick={() => props.onAct("delete")}
      />
      <Show
        when={!props.narrow}
        fallback={
          <>
            <IconButton
              variant="ghost"
              icon={Reply}
              label={t("reply")}
              onClick={() => props.onReply("reply")}
            />
            <span class="mail-grow" />
            <Menu
              placement="bottom-end"
              entries={[
                {
                  label: t("replyAll"),
                  icon: ReplyAll,
                  onSelect: () => props.onReply("reply_all"),
                },
                { label: t("forward"), icon: Forward, onSelect: () => props.onReply("forward") },
                { type: "separator" },
                {
                  label: seen() ? t("markUnread") : t("markRead"),
                  icon: seen() ? Mail : MailOpen,
                  onSelect: () => props.onAct(seen() ? "unread" : "read"),
                },
                {
                  label: flagged() ? t("unstar") : t("star"),
                  icon: Star,
                  onSelect: () => props.onAct(flagged() ? "unstar" : "star"),
                },
                {
                  label: role() === "junk" ? t("notSpam") : t("spam"),
                  icon: OctagonAlert,
                  onSelect: () => props.onAct(spam()),
                },
                { type: "submenu", label: t("moveTo"), icon: FolderInput, entries: moves() },
              ]}
              trigger={(trigger) => (
                <IconButton {...trigger} variant="ghost" icon={Ellipsis} label={t("moreActions")} />
              )}
            />
          </>
        }
      >
        <IconButton
          variant="ghost"
          icon={OctagonAlert}
          label={role() === "junk" ? t("notSpam") : t("spam")}
          onClick={() => props.onAct(spam())}
        />
        <Menu
          entries={moves()}
          trigger={(trigger) => (
            <IconButton {...trigger} variant="ghost" icon={FolderInput} label={t("moveTo")} />
          )}
        />
        <span class="mail-toolbar-gap" aria-hidden="true" />
        <IconButton
          variant="ghost"
          icon={seen() ? Mail : MailOpen}
          label={seen() ? t("markUnread") : t("markRead")}
          shortcut="u"
          onClick={() => props.onAct(seen() ? "unread" : "read")}
        />
        <IconButton
          variant="ghost"
          icon={Star}
          label={t("star")}
          shortcut="s"
          aria-pressed={flagged()}
          onClick={() => props.onAct(flagged() ? "unstar" : "star")}
        />
        <span class="mail-grow" />
        <IconButton
          variant="ghost"
          icon={Reply}
          label={t("reply")}
          shortcut="r"
          onClick={() => props.onReply("reply")}
        />
        <IconButton
          variant="ghost"
          icon={ReplyAll}
          label={t("replyAll")}
          shortcut="a"
          onClick={() => props.onReply("reply_all")}
        />
        <IconButton
          variant="ghost"
          icon={Forward}
          label={t("forward")}
          shortcut="f"
          onClick={() => props.onReply("forward")}
        />
      </Show>
    </div>
  )
}

/** The pane's body: the conversation or the message, scrolled on its own. */
export const ReaderBody = (props: {
  readonly opened: Opened
  readonly commands: ReaderCommands
}): JSX.Element => {
  let element: HTMLDivElement | undefined
  onMount(() => element?.scrollTo({ top: 0 }))
  return (
    <div ref={(node) => (element = node)} class="mail-reader-body" data-mail-reader>
      <Show
        when={props.opened.kind === "thread"}
        fallback={
          <div class="mail-single">
            <MessageView id={props.opened.id} commands={props.commands} level={2} />
          </div>
        }
      >
        <ThreadView
          threadId={props.opened.id}
          focusId={props.opened.focusId}
          commands={props.commands}
        />
      </Show>
    </div>
  )
}
