/** The reading pane: one message, or a conversation with older messages folded. */
import { useHost } from "@audit/component-sdk/web"
import { Button, buttonVariants } from "@audit/ui/button.tsx"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@audit/ui/dialog.tsx"
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  MenuTrigger,
} from "@audit/ui/menu.tsx"
import { Skeleton } from "@audit/ui/skeleton.tsx"
import { useQueryClient } from "@tanstack/react-query"
import {
  Archive,
  ArrowLeft,
  ChevronDown,
  Download,
  Eye,
  FileText,
  FolderInput,
  ImageOff,
  Mail,
  MailOpen,
  OctagonAlert,
  Forward,
  Reply,
  ReplyAll,
  Star,
  Trash2,
  CircleAlert,
  Ellipsis,
} from "lucide-react"
import { type ReactNode, useEffect, useId, useRef, useState } from "react"
import { useMailActions } from "./actions.ts"
import { ApiError, keys, send, useFolders, useMessage, useThread } from "./api.ts"
import { useFolderName } from "./folders.tsx"
import {
  fileSize,
  fullAddress,
  fullDate,
  initialOf,
  listDate,
  type MailtoLink,
  nameOf,
} from "./format.ts"
import { MessageFrame } from "./frame.tsx"
import { useNarrow } from "./live.ts"
import { useT } from "./i18n.ts"
import type {
  Attachment,
  ComposeMode,
  Mailbox,
  Message,
  MessageAction,
  MessageSummary,
} from "./types.ts"
import { IconButton, Notice } from "./ui.tsx"

/** Image types a browser shows in an `<img>` without running anything. */
const PREVIEWABLE = /^image\/(png|jpeg|gif|webp|avif|bmp)$/

export interface ReaderCommands {
  readonly onReply: (messageId: string, mode: ComposeMode) => void
  readonly onMailto: (link: MailtoLink) => void
}

function Addresses({ list }: { readonly list: ReadonlyArray<Mailbox> }) {
  return <>{list.map(fullAddress).join(", ")}</>
}

function AttachmentList({
  message,
  attachments,
}: {
  readonly message: Message
  readonly attachments: ReadonlyArray<Attachment>
}) {
  const host = useHost()
  const { t, locale } = useT()
  const [preview, setPreview] = useState<Attachment | null>(null)
  if (attachments.length === 0) return null
  const url = (attachment: Attachment) =>
    host.apiUrl(`/messages/${message.id}/attachments/${attachment.id}`)
  return (
    <section aria-label={t("attachments")} className="x:flex x:flex-col x:gap-2">
      <h3 className="x:m-0 x:text-xs x:font-medium x:text-fg-muted">
        {t("attachmentCount", { count: attachments.length })}
      </h3>
      <ul className="x:m-0 x:flex x:list-none x:flex-wrap x:gap-2 x:p-0">
        {attachments.map((attachment) => (
          <li
            key={attachment.id}
            className="x:flex x:max-w-full x:items-center x:gap-1 x:rounded-lg x:border x:border-line x:bg-surface x:py-1 x:ps-2.5 x:pe-1"
          >
            <FileText aria-hidden="true" className="x:size-4 x:shrink-0 x:text-fg-muted" />
            <span className="x:min-w-0 x:truncate x:text-sm" title={attachment.filename}>
              {attachment.filename || t("untitledFile")}
            </span>
            <span className="x:shrink-0 x:text-xs x:text-fg-muted">
              {fileSize(attachment.size, locale)}
            </span>
            {PREVIEWABLE.test(attachment.mimeType) && (
              <IconButton
                label={t("previewFile", { name: attachment.filename })}
                icon={Eye}
                onClick={() => setPreview(attachment)}
              />
            )}
            <a
              href={url(attachment)}
              download={attachment.filename}
              aria-label={t("downloadFile", { name: attachment.filename })}
              className={buttonVariants({ variant: "ghost", size: "icon-sm" })}
            >
              <Download aria-hidden="true" />
            </a>
          </li>
        ))}
      </ul>
      <Dialog open={preview !== null} onOpenChange={(open) => !open && setPreview(null)}>
        <DialogContent size="lg">
          <DialogHeader>
            <DialogTitle>{preview?.filename}</DialogTitle>
          </DialogHeader>
          {preview !== null && (
            <img
              src={url(preview)}
              alt={preview.filename}
              referrerPolicy="no-referrer"
              className="x:max-h-[70dvh] x:w-full x:rounded-md x:object-contain"
            />
          )}
        </DialogContent>
      </Dialog>
    </section>
  )
}

function ImagesNotice({
  message,
  onLoad,
}: {
  readonly message: Message
  readonly onLoad: () => void
}) {
  const host = useHost()
  const client = useQueryClient()
  const { t } = useT()
  if (message.remoteImages === 0 || message.imagesAllowed) return null
  const always = async () => {
    try {
      await send(host, "POST", `/messages/${message.id}/sender-images`)
      await client.invalidateQueries({ queryKey: keys.messages })
      host.toast.success(t("imagesAlwaysSaved", { address: message.sender.address }))
      onLoad()
    } catch {
      host.toast.error(t("imagesAlwaysFailed"))
    }
  }
  return (
    <Notice
      icon={ImageOff}
      title={t("imagesBlocked")}
      actions={
        <>
          <Button size="sm" variant="outline" onClick={onLoad}>
            {t("loadImages")}
          </Button>
          {message.sender.verified && (
            <Button size="sm" variant="ghost" onClick={() => void always()}>
              {t("imagesAlways", { address: message.sender.address })}
            </Button>
          )}
        </>
      }
    >
      {t("imagesBlockedWhy")}
    </Notice>
  )
}

function Details({ message }: { readonly message: Message }) {
  const host = useHost()
  const { t, locale } = useT()
  const rows: Array<[string, ReactNode]> = [
    [t("from"), fullAddress(message.from)],
    ...(message.replyTo.length > 0
      ? [[t("replyTo"), <Addresses key="r" list={message.replyTo} />] as [string, ReactNode]]
      : []),
    [t("to"), <Addresses key="t" list={message.to} />],
    ...(message.cc.length > 0
      ? [[t("cc"), <Addresses key="c" list={message.cc} />] as [string, ReactNode]]
      : []),
    ...(message.bcc.length > 0
      ? [[t("bcc"), <Addresses key="b" list={message.bcc} />] as [string, ReactNode]]
      : []),
    [t("received"), fullDate(message.receivedAt, locale, host.timezone)],
    // The sender's own Date header, when it says something else than when the mail arrived.
    ...(Math.abs(new Date(message.date).getTime() - new Date(message.receivedAt).getTime()) >=
    60_000
      ? [[t("date"), fullDate(message.date, locale, host.timezone)] as [string, ReactNode]]
      : []),
    [t("subject"), message.subject || t("noSubject")],
  ]
  return (
    <dl className="x:m-0 x:grid x:grid-cols-[auto_1fr] x:gap-x-3 x:gap-y-1 x:rounded-lg x:bg-recessed x:p-3 x:text-sm">
      {rows.map(([term, value]) => (
        <div key={term} className="x:contents">
          <dt className="x:text-fg-muted">{term}</dt>
          <dd className="x:m-0 x:min-w-0 x:break-words">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

/** A message's header, body and attachments. */
export function MessageBody({
  id,
  commands,
  headingLevel,
  actions,
}: {
  readonly id: string
  readonly commands: ReaderCommands
  /** `h2` for a message on its own, `h3` inside a conversation. */
  readonly headingLevel: "h2" | "h3"
  readonly actions?: ReactNode
}) {
  const host = useHost()
  const { t, locale } = useT()
  const [images, setImages] = useState(false)
  const query = useMessage(host, id, images)
  const act = useMailActions()
  const [details, setDetails] = useState(false)
  const detailsId = useId()
  const markedRead = useRef<string | null>(null)
  const loaded = query.data

  // Opening marks it read once; marking it unread while it stays open is left alone.
  useEffect(() => {
    if (loaded === undefined || markedRead.current === loaded.id) return
    markedRead.current = loaded.id
    if (loaded.seen) return
    void act({
      action: "read",
      messages: [{ id: loaded.id, folderId: loaded.folderId }],
      quiet: true,
    })
  }, [act, loaded])

  if (query.isPending)
    return (
      <div aria-busy="true" className="x:flex x:flex-col x:gap-3 x:p-1">
        <span className="x:sr-only">{t("loadingMessage")}</span>
        <Skeleton className="x:h-5 x:w-2/3" />
        <Skeleton className="x:h-4 x:w-1/3" />
        <Skeleton className="x:h-40 x:w-full" />
      </div>
    )
  if (query.isError)
    return (
      <Notice
        tone="danger"
        announce="alert"
        icon={CircleAlert}
        title={t("messageFailed")}
        actions={
          <Button size="sm" variant="outline" onClick={() => void query.refetch()}>
            {t("retry")}
          </Button>
        }
      >
        {errorText(query.error, t)}
      </Notice>
    )
  const message = query.data
  const Heading = headingLevel
  const files = message.attachments.filter((attachment) => !attachment.inline)
  const recipients = [...message.to, ...message.cc]
  return (
    <article aria-labelledby={`${detailsId}-from`} className="x:flex x:min-w-0 x:flex-col x:gap-3">
      <header className="x:flex x:items-start x:gap-3">
        <span
          aria-hidden="true"
          className="x:flex x:size-9 x:shrink-0 x:items-center x:justify-center x:rounded-full x:bg-recessed x:text-sm x:font-medium x:text-fg-strong"
        >
          {initialOf(message.from)}
        </span>
        <div className="x:flex x:min-w-0 x:flex-1 x:flex-col">
          <Heading
            id={`${detailsId}-from`}
            className="x:m-0 x:flex x:min-w-0 x:flex-wrap x:items-baseline x:gap-x-2 x:text-base x:font-semibold x:text-fg-strong"
          >
            <span className="x:min-w-0 x:truncate">{nameOf(message.from)}</span>
            {message.from.name !== undefined && message.from.name !== "" && (
              <span className="x:min-w-0 x:truncate x:text-sm x:font-normal x:text-fg-muted">
                {message.from.address}
              </span>
            )}
          </Heading>
          <p className="x:m-0 x:flex x:min-w-0 x:items-center x:gap-1 x:text-sm x:text-fg-muted">
            <span className="x:min-w-0 x:truncate">
              {t("toNames", { names: recipients.map(nameOf).join(", ") || t("noRecipients") })}
            </span>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-expanded={details}
              aria-controls={detailsId}
              aria-label={t("details")}
              onClick={() => setDetails((value) => !value)}
            >
              <ChevronDown
                aria-hidden="true"
                className={`x:transition-transform x:motion-reduce:transition-none ${details ? "x:rotate-180" : ""}`}
              />
            </Button>
          </p>
        </div>
        <div className="x:flex x:shrink-0 x:items-center x:gap-1">
          <time
            dateTime={message.receivedAt}
            title={fullDate(message.receivedAt, locale, host.timezone)}
            className="x:text-xs x:text-fg-muted"
          >
            {listDate(message.receivedAt, locale, host.timezone)}
          </time>
          {actions}
          <IconButton
            label={t("reply")}
            icon={Reply}
            onClick={() => commands.onReply(message.id, "reply")}
          />
          <Menu>
            <MenuTrigger
              render={<Button variant="ghost" size="icon-sm" aria-label={t("moreReplies")} />}
            >
              <ChevronDown aria-hidden="true" />
            </MenuTrigger>
            <MenuContent align="end">
              <MenuItem onClick={() => commands.onReply(message.id, "reply_all")}>
                <ReplyAll aria-hidden="true" />
                {t("replyAll")}
              </MenuItem>
              <MenuItem onClick={() => commands.onReply(message.id, "forward")}>
                <Forward aria-hidden="true" />
                {t("forward")}
              </MenuItem>
            </MenuContent>
          </Menu>
        </div>
      </header>
      <div id={detailsId} hidden={!details}>
        {details && <Details message={message} />}
      </div>
      <ImagesNotice message={message} onLoad={() => setImages(true)} />
      {message.document === null ? (
        <Notice icon={Mail} title={t("noBody")}>
          {message.bodyAvailable ? t("noBodyEmpty") : t("noBodyWhy")}
        </Notice>
      ) : (
        <MessageFrame
          messageId={message.id}
          images={message.imagesAllowed}
          onMailto={commands.onMailto}
        />
      )}
      <AttachmentList message={message} attachments={files} />
    </article>
  )
}

/** A plain sentence for a failed request. */
export const errorText = (
  error: unknown,
  t: (key: "offline" | "notFound" | "serverError", vars?: Record<string, string>) => string,
): string => {
  if (error instanceof ApiError) {
    if (error.code === "network") return t("offline")
    if (error.status === 404) return t("notFound")
    if (error.message !== "") return error.message
  }
  return t("serverError")
}

export interface ToolbarProps {
  readonly accountId: string
  readonly folderId: string
  readonly flagged: boolean
  readonly seen: boolean
  readonly onBack: (() => void) | null
  readonly onAct: (action: MessageAction, folderId?: string) => void
  readonly onReply: (mode: ComposeMode) => void
}

/** Actions on what the pane shows, with their shortcuts. */
export function ReaderToolbar({
  accountId,
  folderId,
  flagged,
  seen,
  onBack,
  onAct,
  onReply,
}: ToolbarProps) {
  const host = useHost()
  const { t } = useT()
  const folders = useFolders(host, accountId)
  const folderName = useFolderName()
  const role = folders.data?.find((folder) => folder.id === folderId)?.role ?? null
  const narrow = useNarrow()
  const targets = (folders.data ?? []).filter(
    (folder) => folder.selectable && folder.id !== folderId,
  )
  if (narrow)
    // On a phone: the everyday actions, the rest in one menu, nothing off-screen.
    return (
      <div
        role="toolbar"
        aria-label={t("messageActions")}
        className="x:flex x:shrink-0 x:items-center x:gap-0.5 x:border-b x:border-hairline x:px-2 x:py-1"
      >
        {onBack !== null && (
          <IconButton label={t("backToList")} icon={ArrowLeft} onClick={onBack} />
        )}
        <span className="x:ms-auto" />
        {role !== "archive" && role !== "all" && (
          <IconButton label={t("archive")} icon={Archive} onClick={() => onAct("archive")} />
        )}
        <IconButton label={t("delete")} icon={Trash2} onClick={() => onAct("delete")} />
        <IconButton label={t("reply")} icon={Reply} onClick={() => onReply("reply")} />
        <Menu>
          <MenuTrigger
            render={<Button variant="ghost" size="icon-sm" aria-label={t("moreActions")} />}
          >
            <Ellipsis aria-hidden="true" />
          </MenuTrigger>
          <MenuContent align="end">
            <MenuItem onClick={() => onReply("reply_all")}>
              <ReplyAll aria-hidden="true" />
              {t("replyAll")}
            </MenuItem>
            <MenuItem onClick={() => onReply("forward")}>
              <Forward aria-hidden="true" />
              {t("forward")}
            </MenuItem>
            <MenuSeparator />
            <MenuItem onClick={() => onAct(seen ? "unread" : "read")}>
              {seen ? <Mail aria-hidden="true" /> : <MailOpen aria-hidden="true" />}
              {seen ? t("markUnread") : t("markRead")}
            </MenuItem>
            <MenuItem onClick={() => onAct(flagged ? "unstar" : "star")}>
              <Star aria-hidden="true" />
              {flagged ? t("unstar") : t("star")}
            </MenuItem>
            <MenuItem onClick={() => onAct(role === "junk" ? "not_spam" : "spam")}>
              <OctagonAlert aria-hidden="true" />
              {role === "junk" ? t("notSpam") : t("spam")}
            </MenuItem>
            <MenuSub>
              <MenuSubTrigger>
                <FolderInput aria-hidden="true" />
                {t("moveTo")}
              </MenuSubTrigger>
              <MenuSubContent>
                {targets.map((folder) => (
                  <MenuItem key={folder.id} onClick={() => onAct("move", folder.id)}>
                    {folderName(folder)}
                  </MenuItem>
                ))}
              </MenuSubContent>
            </MenuSub>
          </MenuContent>
        </Menu>
      </div>
    )
  return (
    <div
      role="toolbar"
      aria-label={t("messageActions")}
      className="x:flex x:shrink-0 x:items-center x:gap-0.5 x:overflow-x-auto x:border-b x:border-hairline x:px-2 x:py-1.5"
    >
      {onBack !== null && <IconButton label={t("backToList")} icon={ArrowLeft} onClick={onBack} />}
      {role !== "archive" && role !== "all" && (
        <IconButton
          label={t("archive")}
          icon={Archive}
          shortcut="e"
          onClick={() => onAct("archive")}
        />
      )}
      <IconButton label={t("delete")} icon={Trash2} shortcut="#" onClick={() => onAct("delete")} />
      <IconButton
        label={role === "junk" ? t("notSpam") : t("spam")}
        icon={OctagonAlert}
        onClick={() => onAct(role === "junk" ? "not_spam" : "spam")}
      />
      <Menu>
        <MenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={t("moveTo")} />}>
          <FolderInput aria-hidden="true" />
        </MenuTrigger>
        <MenuContent>
          {targets.map((folder) => (
            <MenuItem key={folder.id} onClick={() => onAct("move", folder.id)}>
              {folderName(folder)}
            </MenuItem>
          ))}
        </MenuContent>
      </Menu>
      <span aria-hidden="true" className="x:mx-1 x:h-5 x:w-px x:bg-line" />
      <IconButton
        label={seen ? t("markUnread") : t("markRead")}
        icon={seen ? Mail : MailOpen}
        shortcut="u"
        onClick={() => onAct(seen ? "unread" : "read")}
      />
      <IconButton
        label={t("star")}
        icon={Star}
        shortcut="s"
        pressed={flagged}
        onClick={() => onAct(flagged ? "unstar" : "star")}
      />
      <span className="x:ms-auto" />
      <IconButton label={t("reply")} icon={Reply} shortcut="r" onClick={() => onReply("reply")} />
      <IconButton
        label={t("replyAll")}
        icon={ReplyAll}
        shortcut="a"
        onClick={() => onReply("reply_all")}
      />
      <IconButton
        label={t("forward")}
        icon={Forward}
        shortcut="f"
        onClick={() => onReply("forward")}
      />
    </div>
  )
}

function CollapsedMessage({
  message,
  onExpand,
}: {
  readonly message: MessageSummary
  readonly onExpand: () => void
}) {
  const host = useHost()
  const { t, locale } = useT()
  return (
    <button
      type="button"
      aria-expanded={false}
      onClick={onExpand}
      className="x:flex x:w-full x:cursor-pointer x:items-center x:gap-3 x:rounded-lg x:px-3 x:py-2 x:text-start x:outline-none x:hover:bg-tint x:focus-visible:outline-2 x:focus-visible:outline-focus x:max-md:min-h-11"
    >
      <span
        aria-hidden="true"
        className="x:flex x:size-7 x:shrink-0 x:items-center x:justify-center x:rounded-full x:bg-recessed x:text-xs x:font-medium"
      >
        {initialOf(message.from)}
      </span>
      <span
        className={`x:w-36 x:shrink-0 x:truncate x:text-sm ${message.seen ? "" : "x:font-semibold x:text-fg-strong"}`}
      >
        {nameOf(message.from)}
      </span>
      <span className="x:min-w-0 x:flex-1 x:truncate x:text-sm x:text-fg-muted">
        {message.snippet}
      </span>
      <time dateTime={message.receivedAt} className="x:shrink-0 x:text-xs x:text-fg-muted">
        {listDate(message.receivedAt, locale, host.timezone)}
      </time>
      {!message.seen && <span className="x:sr-only">{t("unread")}</span>}
    </button>
  )
}

/** A conversation: older messages folded, unread ones, the newest and `focusId` open. */
export function ThreadView({
  threadId,
  focusId,
  commands,
}: {
  readonly threadId: string
  readonly focusId: string | null
  readonly commands: ReaderCommands
}) {
  const host = useHost()
  const { t } = useT()
  const query = useThread(host, threadId)
  const [expanded, setExpanded] = useState<ReadonlySet<string> | null>(null)
  const focused = useRef<HTMLLIElement>(null)

  const messages = query.data?.messages
  // Chosen once, when the conversation first loads: reading it must not fold what was unread.
  if (expanded === null && messages !== undefined)
    setExpanded(
      new Set(
        messages
          .filter(
            (message, index, all) =>
              !message.seen || index === all.length - 1 || message.id === focusId,
          )
          .map((message) => message.id),
      ),
    )
  const open = expanded ?? new Set<string>()

  useEffect(() => {
    if (focusId !== null && messages !== undefined)
      focused.current?.scrollIntoView({ block: "start" })
  }, [focusId, messages])

  if (query.isPending)
    return (
      <div aria-busy="true" className="x:flex x:flex-col x:gap-3 x:p-4">
        <span className="x:sr-only">{t("loadingMessage")}</span>
        <Skeleton className="x:h-6 x:w-1/2" />
        <Skeleton className="x:h-40 x:w-full" />
      </div>
    )
  if (query.isError)
    return (
      <div className="x:p-4">
        <Notice
          tone="danger"
          announce="alert"
          icon={CircleAlert}
          title={t("messageFailed")}
          actions={
            <Button size="sm" variant="outline" onClick={() => void query.refetch()}>
              {t("retry")}
            </Button>
          }
        >
          {errorText(query.error, t)}
        </Notice>
      </div>
    )
  const subject = query.data.messages[0]?.subject || t("noSubject")
  return (
    <div className="x:flex x:flex-col x:gap-3 x:p-4 x:max-md:p-3">
      <h2 className="x:m-0 x:text-lg x:font-semibold x:break-words x:text-fg-strong">{subject}</h2>
      <ol
        className="x:m-0 x:flex x:list-none x:flex-col x:gap-2 x:p-0"
        aria-label={t("conversation")}
      >
        {query.data.messages.map((message) => (
          <li
            key={message.id}
            ref={message.id === focusId ? focused : undefined}
            className="x:rounded-lg x:border x:border-hairline x:bg-surface"
          >
            {open.has(message.id) ? (
              <div className="x:p-3">
                <MessageBody id={message.id} commands={commands} headingLevel="h3" />
              </div>
            ) : (
              <CollapsedMessage
                message={message}
                onExpand={() => setExpanded(new Set([...open, message.id]))}
              />
            )}
          </li>
        ))}
      </ol>
    </div>
  )
}
