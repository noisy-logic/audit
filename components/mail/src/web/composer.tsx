/**
 * Writing: recipients with suggestions, subject and plain text, attachments with upload progress,
 * saved as you type, sent with a window to undo. Mail is written as plain text: the server sends
 * what it is given as is, and a plain message reads the same in every client.
 */
import { useHost, type WebHost } from "@audit/component-sdk/web"
import { Button } from "@audit/ui/button.tsx"
import { Input } from "@audit/ui/input.tsx"
import { Progress } from "@audit/ui/progress.tsx"
import { Select } from "@audit/ui/select.tsx"
import { Spinner } from "@audit/ui/spinner.tsx"
import { Textarea } from "@audit/ui/textarea.tsx"
import { hashKey, useQueryClient } from "@tanstack/react-query"
import {
  Check,
  CircleAlert,
  CircleHelp,
  Clock,
  FileText,
  Paperclip,
  Send,
  Trash2,
  X,
} from "lucide-react"
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react"
import { ApiError, keys, type Limits, send, useAccounts, useDraft } from "./api.ts"
import { fileSize, parseAddresses } from "./format.ts"
import { useT } from "./i18n.ts"
import type { Draft, Mailbox } from "./types.ts"
import { RecipientField } from "./recipients.tsx"
import { Notice } from "./ui.tsx"

const SAVE_DELAY_MS = 800
const RETRY_DELAY_MS = 5_000

type SaveState = "saved" | "dirty" | "saving" | "failed"

interface Fields {
  readonly to: ReadonlyArray<Mailbox>
  readonly cc: ReadonlyArray<Mailbox>
  readonly bcc: ReadonlyArray<Mailbox>
  readonly subject: string
  readonly text: string
}

const fieldsOf = (draft: Draft): Fields => ({
  to: draft.to,
  cc: draft.cc,
  bcc: draft.bcc,
  subject: draft.subject,
  text: draft.text,
})

const EDITABLE = new Set(["draft", "failed", "unknown"])

interface Upload {
  readonly key: string
  readonly name: string
  readonly size: number
  readonly progress: number
  readonly error: string | null
  readonly abort: () => void
}

/** Sends one file with progress; `fetch` cannot report upload progress. */
const uploadFile = (
  host: WebHost,
  draftId: string,
  file: File,
  onProgress: (fraction: number) => void,
): { readonly done: Promise<void>; readonly abort: () => void } => {
  const xhr = new XMLHttpRequest()
  const { promise: done, resolve, reject } = Promise.withResolvers<void>()
  xhr.open(
    "POST",
    host.apiUrl(`/drafts/${draftId}/attachments?filename=${encodeURIComponent(file.name)}`),
  )
  xhr.setRequestHeader("content-type", file.type || "application/octet-stream")
  xhr.upload.addEventListener("progress", (event) => {
    if (event.lengthComputable) onProgress(event.loaded / event.total)
  })
  xhr.addEventListener("load", () => {
    if (xhr.status >= 200 && xhr.status < 300) return resolve()
    let code = `http_${xhr.status}`
    let message = ""
    try {
      const body = JSON.parse(xhr.responseText) as { error?: { code?: string; message?: string } }
      code = body.error?.code ?? code
      message = body.error?.message ?? ""
    } catch {
      // Not JSON: the status says enough.
    }
    reject(new ApiError(xhr.status, code, message))
  })
  xhr.addEventListener("error", () => reject(new ApiError(0, "network", "")))
  xhr.addEventListener("abort", () => reject(new ApiError(0, "aborted", "")))
  xhr.send(file)
  return { done, abort: () => xhr.abort() }
}

/** What a draft's state means, and what to do about it. */
function StateNotice({ draft, onUndo }: { readonly draft: Draft; readonly onUndo: () => void }) {
  const { t } = useT()
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (draft.state !== "queued") return
    const timer = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(timer)
  }, [draft.state])
  switch (draft.state) {
    case "draft":
      return draft.rejected.length > 0 ? (
        <Notice tone="warning" icon={CircleAlert} title={t("rejectedTitle")}>
          {t("rejectedBody", { addresses: draft.rejected.join(", ") })}
        </Notice>
      ) : null
    case "queued": {
      const seconds = Math.max(
        0,
        Math.ceil(((draft.sendAt === null ? now : new Date(draft.sendAt).getTime()) - now) / 1000),
      )
      return (
        <Notice
          icon={Clock}
          announce="status"
          title={t("queuedTitle", { count: seconds })}
          actions={
            <Button size="sm" variant="outline" onClick={onUndo}>
              {t("undo")}
            </Button>
          }
        />
      )
    }
    case "sending":
      return (
        <Notice icon={Send} announce="status" title={t("sendingTitle")}>
          {t("sendingBody")}
        </Notice>
      )
    case "sent":
      return (
        <Notice
          tone={draft.rejected.length > 0 ? "warning" : "info"}
          icon={Check}
          announce="status"
          title={t("sentTitle")}
        >
          {draft.rejected.length > 0 && t("rejectedBody", { addresses: draft.rejected.join(", ") })}
        </Notice>
      )
    case "failed":
      return (
        <Notice tone="danger" announce="alert" icon={CircleAlert} title={t("failedTitle")}>
          <p className="x:m-0">{draft.lastError ?? ""}</p>
          <p className="x:m-0">{t("failedBody")}</p>
        </Notice>
      )
    case "unknown":
      return (
        <Notice tone="warning" announce="alert" icon={CircleHelp} title={t("unknownTitle")}>
          <p className="x:m-0">{t("unknownBody")}</p>
          <p className="x:m-0">{t("unknownAdvice")}</p>
        </Notice>
      )
  }
}

export interface ComposerProps {
  readonly draftId: string
  /** The draft's account changed: the message now lives under a new id. */
  readonly onReplaced: (draftId: string) => void
  /** After sending, discarding or closing. */
  readonly onDone: () => void
  /** Called with the draft once it is queued, for the undo message. */
  readonly onQueued: (draft: Draft) => void
  /** Title bar buttons of the docked window. */
  readonly chrome?: (title: string, saveState: ReactNode) => ReactNode
  /** Puts the cursor in the first empty field. */
  readonly focusOnOpen?: boolean
}

export function Composer(props: ComposerProps) {
  const host = useHost()
  const { t } = useT()
  const query = useDraft(host, props.draftId)
  if (query.isPending)
    return (
      <div
        className="x:flex x:items-center x:gap-2 x:p-4 x:text-sm x:text-fg-muted"
        aria-busy="true"
      >
        <Spinner aria-hidden="true" />
        {t("loading")}
      </div>
    )
  if (query.isError)
    return (
      <div className="x:p-4">
        <Notice tone="danger" announce="alert" icon={CircleAlert} title={t("draftFailed")}>
          {query.error instanceof ApiError && query.error.status === 404
            ? t("draftGone")
            : t("offline")}
        </Notice>
      </div>
    )
  return <ComposerForm {...props} draft={query.data} refetch={query.refetch} />
}

function ComposerForm({
  draftId,
  draft,
  refetch,
  onReplaced,
  onDone,
  onQueued,
  chrome,
  focusOnOpen,
}: ComposerProps & { readonly draft: Draft; readonly refetch: () => Promise<unknown> }) {
  const host = useHost()
  const client = useQueryClient()
  const { t, locale } = useT()
  const accounts = useAccounts(host)
  const [initial] = useState(() => fieldsOf(draft))
  const [fields, setFields] = useState<Fields>(initial)
  const [pending, setPending] = useState({ to: "", cc: "", bcc: "" })
  const [copies, setCopies] = useState(initial.cc.length > 0 || initial.bcc.length > 0)
  const [saveState, setSaveState] = useState<SaveState>("saved")
  const [sending, setSending] = useState(false)
  // Set before the first await, so a second Ctrl+Enter in the same moment does not send again.
  const sendingNow = useRef(false)
  const [error, setError] = useState<string | null>(null)
  const [uploads, setUploads] = useState<ReadonlyArray<Upload>>([])
  const fileInput = useRef<HTMLInputElement>(null)
  // The fields as last sent to the server, and the version being edited.
  const saved = useRef<Fields>(initial)
  const version = useRef(0)
  const latest = useRef<Fields>(initial)
  const editable = EDITABLE.has(draft.state)
  const limits: Limits | undefined = accounts.data?.limits

  const save = useCallback(async (): Promise<boolean> => {
    const current = latest.current
    if (current === saved.current) return true
    const at = version.current
    setSaveState("saving")
    try {
      const answer = await send<{ draft: Draft }>(host, "PATCH", `/drafts/${draftId}`, current)
      saved.current = current
      client.setQueryData(keys.draft(draftId), answer.draft)
      if (version.current === at) setSaveState("saved")
      return true
    } catch (failure) {
      setSaveState("failed")
      if (failure instanceof ApiError && failure.code === "not_editable") {
        setError(t("notEditable"))
        void refetch()
      }
      return false
    }
  }, [client, draftId, host, refetch, t])

  // A change made elsewhere (another tab, a send that came back) reaches a form with nothing
  // unsaved; edits not yet saved win and overwrite it on their save.
  useEffect(() => {
    const hash = hashKey(keys.draft(draftId))
    return client.getQueryCache().subscribe((event) => {
      if (event.type !== "updated" || event.query.queryHash !== hash) return
      const cached = client.getQueryData<Draft>(keys.draft(draftId))
      if (cached === undefined || latest.current !== saved.current) return
      const remote = fieldsOf(cached)
      if (JSON.stringify(remote) === JSON.stringify(saved.current)) return
      saved.current = remote
      latest.current = remote
      setFields(remote)
      if (remote.cc.length > 0 || remote.bcc.length > 0) setCopies(true)
    })
  }, [client, draftId])

  // Saves a moment after typing stops; a failed save is tried again while the message can still
  // change (a refused save refetches it, and a queued or sent one cannot).
  useEffect(() => {
    if (!editable || fields === saved.current) return
    const timer = setTimeout(
      () => void save(),
      saveState === "failed" ? RETRY_DELAY_MS : SAVE_DELAY_MS,
    )
    return () => clearTimeout(timer)
  }, [editable, fields, save, saveState])

  // Leaving with unsaved changes asks first.
  useEffect(() => {
    if (saveState === "saved" && uploads.every((upload) => upload.error !== null)) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
    }
    addEventListener("beforeunload", warn)
    return () => removeEventListener("beforeunload", warn)
  }, [saveState, uploads])

  // Closing the composer some other way still saves what was typed.
  useEffect(
    () => () => {
      const current = latest.current
      if (current !== saved.current) {
        void host.fetch(`/drafts/${draftId}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(current),
          keepalive: true,
        })
      }
    },
    [draftId, host],
  )

  const change = (patch: Partial<Fields>) => {
    version.current++
    const next = { ...fields, ...patch }
    latest.current = next
    setFields(next)
    setSaveState("dirty")
    setError(null)
  }

  const used = draft.attachments.reduce((sum, attachment) => sum + attachment.size, 0)
  const attach = (files: FileList | null) => {
    if (files === null || limits === undefined) return
    let room = limits.attachmentBytes - used - uploads.reduce((sum, upload) => sum + upload.size, 0)
    for (const file of files) {
      const key = crypto.randomUUID()
      if (file.size > room) {
        setUploads((list) => [
          ...list,
          {
            key,
            name: file.name,
            size: 0,
            progress: 0,
            error: t("tooLarge", { limit: fileSize(limits.attachmentBytes, locale) }),
            abort: () => {},
          },
        ])
        continue
      }
      room -= file.size
      const update = (patch: Partial<Upload>) =>
        setUploads((list) =>
          list.map((upload) => (upload.key === key ? { ...upload, ...patch } : upload)),
        )
      const started = uploadFile(host, draftId, file, (progress) => update({ progress }))
      setUploads((list) => [
        ...list,
        { key, name: file.name, size: file.size, progress: 0, error: null, abort: started.abort },
      ])
      started.done.then(
        async () => {
          await refetch()
          setUploads((list) => list.filter((upload) => upload.key !== key))
        },
        (failure: unknown) => {
          if (failure instanceof ApiError && failure.code === "aborted") {
            setUploads((list) => list.filter((upload) => upload.key !== key))
            return
          }
          update({
            error:
              failure instanceof ApiError && failure.code === "too_large"
                ? t("tooLarge", { limit: fileSize(limits.attachmentBytes, locale) })
                : failure instanceof ApiError && failure.code === "network"
                  ? t("uploadOffline")
                  : t("uploadFailed"),
            size: 0,
          })
        },
      )
    }
  }

  const removeAttachment = async (id: string) => {
    try {
      await send(host, "DELETE", `/drafts/${draftId}/attachments/${id}`)
      await refetch()
    } catch {
      host.toast.error(t("removeFileFailed"))
    }
  }

  const changeAccount = async (accountId: string) => {
    if (accountId === draft.accountId) return
    try {
      const answer = await send<{ draft: Draft }>(host, "POST", "/drafts", { accountId, ...fields })
      await send(host, "DELETE", `/drafts/${draftId}`)
      saved.current = latest.current
      onReplaced(answer.draft.id)
    } catch {
      host.toast.error(t("changeAccountFailed"))
    }
  }

  const sendNow = async () => {
    if (limits === undefined || !editable || sendingNow.current) return
    // Addresses still being typed count.
    let next = fields
    for (const field of ["to", "cc", "bcc"] as const) {
      const text = pending[field]
      if (text.trim() === "") continue
      const { mailboxes, invalid } = parseAddresses(text)
      if (invalid.length > 0) {
        setError(t("invalidAddresses", { addresses: invalid.join(", ") }))
        return
      }
      next = { ...next, [field]: [...next[field], ...mailboxes] }
    }
    setPending({ to: "", cc: "", bcc: "" })
    const count = next.to.length + next.cc.length + next.bcc.length
    if (count === 0) return setError(t("noRecipientsError"))
    if (count > limits.recipients)
      return setError(t("tooManyRecipients", { count: limits.recipients }))
    if (uploads.some((upload) => upload.error === null)) return setError(t("waitForUploads"))
    if (next !== fields) {
      version.current++
      setFields(next)
      latest.current = next
    }
    sendingNow.current = true
    setSending(true)
    try {
      if (!(await save())) {
        setError(t("saveBeforeSend"))
        return
      }
      const answer = await send<{ draft: Draft }>(host, "POST", `/drafts/${draftId}/send`)
      client.setQueryData(keys.draft(draftId), answer.draft)
      void client.invalidateQueries({ queryKey: keys.drafts })
      onQueued(answer.draft)
      onDone()
    } catch (failure) {
      setError(
        failure instanceof ApiError && failure.code === "network"
          ? t("sendOffline")
          : failure instanceof ApiError && failure.message !== ""
            ? failure.message
            : t("sendFailed"),
      )
    } finally {
      sendingNow.current = false
      setSending(false)
    }
  }

  const discard = async () => {
    try {
      await send(host, "DELETE", `/drafts/${draftId}`)
      saved.current = latest.current
      void client.invalidateQueries({ queryKey: keys.drafts })
      host.toast.success(t("discarded"))
      onDone()
    } catch {
      host.toast.error(t("discardFailed"))
    }
  }

  const undo = async () => {
    try {
      await send(host, "POST", `/drafts/${draftId}/undo`)
      await refetch()
    } catch {
      host.toast.error(t("tooLate"))
    }
  }

  const saveLabel: ReactNode =
    saveState === "saving" ? (
      <>
        <Spinner aria-hidden="true" className="x:size-3" />
        {t("saving")}
      </>
    ) : saveState === "failed" && editable ? (
      <span className="x:text-danger">{t("notSavedRetrying")}</span>
    ) : saveState === "dirty" || saveState === "failed" ? (
      t("unsaved")
    ) : (
      <>
        <Check aria-hidden="true" className="x:size-3" />
        {t("saved")}
      </>
    )
  const status = (
    <output className="x:flex x:items-center x:gap-1 x:text-xs x:text-fg-muted">{saveLabel}</output>
  )

  const title = fields.subject.trim() === "" ? t("newMessage") : fields.subject
  const accountOptions = (accounts.data?.accounts ?? []).map((account) => ({
    value: account.id,
    label: account.displayName === "" ? account.email : `${account.displayName} <${account.email}>`,
  }))
  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Ctrl+Enter sends from any field
    <form
      aria-label={title}
      className="x:flex x:min-h-0 x:flex-1 x:flex-col"
      onSubmit={(event) => {
        event.preventDefault()
        void sendNow()
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault()
          void sendNow()
        }
      }}
    >
      {chrome?.(title, status)}
      <div className="x:flex x:min-h-0 x:flex-1 x:flex-col x:gap-2 x:overflow-y-auto x:px-3 x:pb-2">
        <StateNotice draft={draft} onUndo={() => void undo()} />
        <fieldset
          disabled={!editable}
          className="x:m-0 x:flex x:min-w-0 x:flex-col x:border-0 x:p-0"
        >
          <legend className="x:sr-only">{t("recipientsAndSubject")}</legend>
          {accountOptions.length > 1 && (
            <div className="x:flex x:items-center x:gap-1 x:border-b x:border-hairline x:py-1">
              <span className="x:w-12 x:shrink-0 x:text-sm x:text-fg-muted" id={`${draftId}-from`}>
                {t("from")}
              </span>
              <Select
                size="sm"
                aria-labelledby={`${draftId}-from`}
                options={accountOptions}
                value={draft.accountId}
                disabled={draft.attachments.length > 0 || draft.mode !== null}
                onValueChange={(value) => void changeAccount(value)}
                className="x:min-w-0 x:flex-1"
              />
            </div>
          )}
          <RecipientField
            label={t("to")}
            value={fields.to}
            onChange={(to) => change({ to })}
            pending={pending.to}
            onPending={(to) => setPending((value) => ({ ...value, to }))}
            {...(focusOnOpen === true && fields.to.length === 0 ? { autoFocus: true } : {})}
          />
          {copies ? (
            <>
              <RecipientField
                label={t("cc")}
                value={fields.cc}
                onChange={(cc) => change({ cc })}
                pending={pending.cc}
                onPending={(cc) => setPending((value) => ({ ...value, cc }))}
              />
              <RecipientField
                label={t("bcc")}
                value={fields.bcc}
                onChange={(bcc) => change({ bcc })}
                pending={pending.bcc}
                onPending={(bcc) => setPending((value) => ({ ...value, bcc }))}
              />
            </>
          ) : (
            <Button
              type="button"
              variant="link"
              size="xs"
              className="x:self-end"
              onClick={() => setCopies(true)}
            >
              {t("addCcBcc")}
            </Button>
          )}
          <Input
            aria-label={t("subject")}
            placeholder={t("subject")}
            value={fields.subject}
            maxLength={998}
            onChange={(event) => change({ subject: event.target.value.replace(/[\r\n]/g, " ") })}
            className="x:mt-1 x:border-0 x:border-b x:border-hairline x:px-0 x:shadow-none x:rounded-none x:focus-visible:outline-none"
          />
        </fieldset>
        <Textarea
          aria-label={t("messageText")}
          value={fields.text}
          readOnly={!editable}
          onChange={(event) => change({ text: event.target.value })}
          {...(focusOnOpen === true && fields.to.length > 0 ? { autoFocus: true } : {})}
          className="x:min-h-48 x:flex-1 x:resize-none x:border-0 x:px-0 x:shadow-none x:focus-visible:outline-none"
        />
        {(draft.attachments.length > 0 || uploads.length > 0) && (
          <ul
            aria-label={t("attachments")}
            className="x:m-0 x:flex x:list-none x:flex-col x:gap-1 x:p-0"
          >
            {draft.attachments.map((attachment) => (
              <li
                key={attachment.id}
                className="x:flex x:items-center x:gap-2 x:rounded-md x:bg-recessed x:py-1 x:ps-2 x:pe-1 x:text-sm"
              >
                <FileText aria-hidden="true" className="x:size-4 x:shrink-0 x:text-fg-muted" />
                <span className="x:min-w-0 x:flex-1 x:truncate">{attachment.filename}</span>
                <span className="x:text-xs x:text-fg-muted">
                  {fileSize(attachment.size, locale)}
                </span>
                {editable && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t("removeFile", { name: attachment.filename })}
                    onClick={() => void removeAttachment(attachment.id)}
                  >
                    <X aria-hidden="true" />
                  </Button>
                )}
              </li>
            ))}
            {uploads.map((upload) => (
              <li
                key={upload.key}
                className="x:flex x:flex-col x:gap-1 x:rounded-md x:bg-recessed x:px-2 x:py-1 x:text-sm"
              >
                <span className="x:flex x:items-center x:gap-2">
                  <Paperclip aria-hidden="true" className="x:size-4 x:shrink-0 x:text-fg-muted" />
                  <span className="x:min-w-0 x:flex-1 x:truncate">{upload.name}</span>
                  {upload.error === null ? (
                    <span className="x:text-xs x:text-fg-muted">
                      {Math.round(upload.progress * 100)}%
                    </span>
                  ) : null}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={
                      upload.error === null
                        ? t("cancelUpload", { name: upload.name })
                        : t("dismiss")
                    }
                    onClick={() => {
                      upload.abort()
                      setUploads((list) => list.filter((other) => other.key !== upload.key))
                    }}
                  >
                    <X aria-hidden="true" />
                  </Button>
                </span>
                {upload.error === null ? (
                  <Progress
                    value={Math.round(upload.progress * 100)}
                    aria-label={t("uploading", { name: upload.name })}
                  />
                ) : (
                  <span role="alert" className="x:text-xs x:text-danger">
                    {upload.error}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        {error !== null && (
          <p role="alert" className="x:m-0 x:flex x:items-center x:gap-1.5 x:text-sm x:text-danger">
            <CircleAlert aria-hidden="true" className="x:size-4 x:shrink-0" />
            {error}
          </p>
        )}
      </div>
      <div className="x:flex x:shrink-0 x:flex-wrap x:items-center x:gap-2 x:border-t x:border-hairline x:px-3 x:py-2">
        {editable && (
          <>
            <Button type="submit" disabled={sending} aria-keyshortcuts="Control+Enter Meta+Enter">
              {sending ? <Spinner aria-hidden="true" /> : <Send aria-hidden="true" />}
              {draft.state === "draft" ? t("send") : t("sendAgain")}
            </Button>
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              onChange={(event) => {
                attach(event.target.files)
                event.target.value = ""
              }}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t("attachFiles")}
              onClick={() => fileInput.current?.click()}
            >
              <Paperclip aria-hidden="true" />
            </Button>
          </>
        )}
        {chrome === undefined && status}
        {limits !== undefined && used > 0 && (
          <span className="x:text-xs x:text-fg-muted">
            {t("attachmentRoom", {
              used: fileSize(used, locale),
              limit: fileSize(limits.attachmentBytes, locale),
            })}
          </span>
        )}
        <span className="x:ms-auto" />
        {(editable || draft.state === "sent") && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t("discard")}
            onClick={() => void discard()}
          >
            <Trash2 aria-hidden="true" />
          </Button>
        )}
      </div>
    </form>
  )
}
