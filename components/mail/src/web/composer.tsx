/**
 * Writing: recipients with suggestions, subject and plain text, attachments with upload progress,
 * saved as you type, sent with a window to undo; and the list of drafts and the outbox. Mail is
 * written as plain text (see `composer.ts`): the app's rich text editor yields the app's own
 * document, which mail servers and other clients cannot read, so the composer stays a text field.
 */
import { Button, IconButton } from "@audit/kit/button"
import { Badge } from "@audit/kit/badge"
import { EmptyState, ErrorState } from "@audit/kit/empty"
import { Select } from "@audit/kit/select"
import { Spinner } from "@audit/kit/spinner"
import {
  Check,
  CircleAlert,
  CircleHelp,
  Clock,
  FileText,
  Maximize2,
  Minus,
  Paperclip,
  Send,
  Trash2,
  X,
} from "lucide-solid"
import { hashKey } from "@tanstack/query-core"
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
import {
  ApiError,
  type Contact,
  contactsQuery,
  draftQuery,
  draftsQuery,
  keys,
  send,
} from "./api.ts"
import { createQuery, useMail } from "./app.tsx"
import {
  changeAccount,
  type Fields,
  fieldsOf,
  isEditable,
  RETRY_DELAY_MS,
  readyToSend,
  SAVE_DELAY_MS,
  type SaveState,
  saveOnLeave,
  secondsToSend,
  sendDraft,
  uploadError,
  uploadFile,
} from "./composer.ts"
import { fileSize, fullAddress, listDate, nameOf } from "./format.ts"
import type { TextKey } from "./i18n.ts"
import { outboxOrder } from "./model.ts"
import {
  addTyped,
  contactMailbox,
  recipientKey,
  SEVERAL_ADDRESSES,
  SUGGEST_DELAY_MS,
  visibleSuggestions,
} from "./recipients.ts"
import type { Draft, DraftState, Mailbox } from "./types.ts"

/** A recipient field: chips for the chosen addresses, a combobox for the next. */
const RecipientField = (props: {
  readonly label: string
  readonly value: ReadonlyArray<Mailbox>
  readonly onChange: (value: ReadonlyArray<Mailbox>) => void
  readonly pending: string
  readonly onPending: (text: string) => void
  readonly autofocus?: boolean
}) => {
  const { context, host, t } = useMail()
  const id = createUniqueId()
  const [open, setOpen] = createSignal(false)
  const [active, setActive] = createSignal(0)
  const [moved, setMoved] = createSignal(false)
  const [query, setQuery] = createSignal("")
  let timer = 0
  createEffect(
    on(
      () => props.pending.trim(),
      (text) => {
        clearTimeout(timer)
        timer = window.setTimeout(() => setQuery(text), SUGGEST_DELAY_MS)
      },
    ),
  )
  onCleanup(() => clearTimeout(timer))
  const contacts = createQuery(context, () => contactsQuery(host, query()))
  const suggestions = createMemo(() =>
    visibleSuggestions(query(), props.pending, contacts().data ?? [], props.value),
  )
  const showList = () => open() && suggestions().length > 0
  const commit = (text: string) => {
    const { value, pending } = addTyped(props.value, text)
    props.onChange(value)
    props.onPending(pending)
  }
  const choose = (contact: Contact) => {
    props.onChange([...props.value, contactMailbox(contact)])
    props.onPending("")
    setOpen(false)
  }
  let input: HTMLInputElement | undefined
  onMount(() => {
    if (props.autofocus === true) input?.focus()
  })
  return (
    <div class="mail-recipients">
      <label class="mail-recipients-label" for={id}>
        {props.label}
      </label>
      <div class="mail-recipients-box">
        <ul class="mail-chips" aria-label={t("recipientsOf", { field: props.label })}>
          <For each={props.value}>
            {(entry) => (
              <li class="mail-chip" title={fullAddress(entry)}>
                <span dir="auto">{nameOf(entry)}</span>
                <button
                  type="button"
                  class="mail-chip-remove"
                  aria-label={t("removeRecipient", { name: fullAddress(entry) })}
                  onClick={() =>
                    props.onChange(props.value.filter((other) => other.address !== entry.address))
                  }
                >
                  <X size={12} aria-hidden="true" />
                </button>
              </li>
            )}
          </For>
        </ul>
        <input
          ref={(node) => (input = node)}
          id={id}
          class="mail-recipients-input"
          role="combobox"
          aria-expanded={showList()}
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-activedescendant={showList() ? `${id}-option-${active()}` : undefined}
          autocomplete="off"
          autocapitalize="none"
          spellcheck={false}
          value={props.pending}
          onInput={(event) => {
            props.onPending(event.currentTarget.value)
            setOpen(true)
            setActive(0)
            setMoved(false)
          }}
          onKeyDown={(event) => {
            const decision = recipientKey(event.key, {
              value: props.value,
              pending: props.pending,
              showList: showList(),
              suggestions: suggestions(),
              active: active(),
              moved: moved(),
            })
            if (decision === null) return
            switch (decision.kind) {
              case "move":
                event.preventDefault()
                setMoved(true)
                setActive(decision.active)
                return
              case "choose":
                event.preventDefault()
                choose(decision.contact)
                return
              case "commit":
                if (decision.prevent) event.preventDefault()
                commit(props.pending)
                return
              case "close":
                event.preventDefault()
                event.stopPropagation()
                setOpen(false)
                return
              case "removeLast":
                props.onChange(props.value.slice(0, -1))
            }
          }}
          onPaste={(event) => {
            const text = event.clipboardData?.getData("text") ?? ""
            if (SEVERAL_ADDRESSES.test(text)) {
              event.preventDefault()
              commit(`${props.pending}${text}`)
            }
          }}
          onBlur={() => {
            setOpen(false)
            if (props.pending.trim() !== "") commit(props.pending)
          }}
        />
        <Show when={showList()}>
          <div
            id={`${id}-list`}
            class="mail-suggestions"
            // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- the combobox pattern: suggestions for typed text
            role="listbox"
            aria-label={t("suggestions")}
          >
            <For each={suggestions()}>
              {(contact, index) => (
                // oxlint-disable-next-line jsx-a11y/interactive-supports-focus -- keys reach options through the combobox
                <div
                  id={`${id}-option-${index()}`}
                  class="mail-suggestion"
                  // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- an option of that list
                  role="option"
                  aria-selected={index() === active()}
                  onMouseDown={(event) => {
                    event.preventDefault()
                    choose(contact)
                  }}
                >
                  <span dir="auto">{contact.name || contact.address}</span>
                  <Show when={contact.name !== ""}>
                    <span class="mail-muted">{contact.address}</span>
                  </Show>
                </div>
              )}
            </For>
          </div>
        </Show>
      </div>
    </div>
  )
}

/** What a draft's state means, and what to do about it. */
const StateNotice = (props: { readonly draft: Draft; readonly onUndo: () => void }) => {
  const { t } = useMail()
  const [now, setNow] = createSignal(Date.now())
  const timer = setInterval(() => setNow(Date.now()), 500)
  onCleanup(() => clearInterval(timer))
  const notice = (
    tone: "info" | "warning" | "danger",
    icon: typeof Clock,
    title: string,
    body: JSX.Element,
    action?: JSX.Element,
  ) => {
    const Icon = icon
    return (
      <div class="mail-notice" data-tone={tone} role={tone === "info" ? "status" : "alert"}>
        <Icon size={16} aria-hidden="true" />
        <div class="mail-notice-text">
          <p class="mail-notice-title">{title}</p>
          {body}
          {action}
        </div>
      </div>
    )
  }
  return (
    <>
      {(() => {
        const draft = props.draft
        switch (draft.state) {
          case "draft":
            return draft.rejected.length > 0
              ? notice(
                  "warning",
                  CircleAlert,
                  t("rejectedTitle"),
                  <p>{t("rejectedBody", { addresses: draft.rejected.join(", ") })}</p>,
                )
              : null
          case "queued":
            return notice(
              "info",
              Clock,
              t("queuedTitle", { count: secondsToSend(draft, now()) }),
              null,
              <div class="mail-notice-actions">
                <Button size="sm" variant="secondary" onClick={() => props.onUndo()}>
                  {t("undo")}
                </Button>
              </div>,
            )
          case "sending":
            return notice(
              "info",
              Send,
              t("sendingTitle"),
              <p class="mail-muted">{t("sendingBody")}</p>,
            )
          case "sent":
            return notice(
              draft.rejected.length > 0 ? "warning" : "info",
              Check,
              t("sentTitle"),
              draft.rejected.length > 0 ? (
                <p>{t("rejectedBody", { addresses: draft.rejected.join(", ") })}</p>
              ) : null,
            )
          case "failed":
            return notice(
              "danger",
              CircleAlert,
              t("failedTitle"),
              <>
                <Show when={draft.lastError}>
                  <p>{t("serverSaid", { message: draft.lastError ?? "" })}</p>
                </Show>
                <p class="mail-muted">{t("failedBody")}</p>
              </>,
            )
          case "unknown":
            return notice(
              "warning",
              CircleHelp,
              t("unknownTitle"),
              <>
                <p>{t("unknownBody")}</p>
                <p class="mail-muted">{t("unknownAdvice")}</p>
              </>,
            )
        }
      })()}
    </>
  )
}

interface Upload {
  readonly key: string
  readonly name: string
  readonly size: number
  readonly progress: number
  readonly error: string | null
  readonly abort: () => void
}

export interface ComposerProps {
  readonly draftId: string
  /** The draft's account changed: the message now lives under a new id. */
  readonly onReplaced: (draftId: string) => void
  /** After sending, discarding or closing. */
  readonly onDone: () => void
  /** With the draft once it is queued, for the undo message. */
  readonly onQueued: (draft: Draft) => void
  /** The bar above the form: its title and the save state. */
  readonly chrome: (title: string, status: JSX.Element) => JSX.Element
}

/** A message being written; it loads its draft first. */
export const Composer = (props: ComposerProps) => {
  const { context, host, t } = useMail()
  const query = createQuery(context, () => ({
    ...draftQuery(host, props.draftId),
    staleTime: 5_000,
  }))
  return (
    <Show
      when={query().data}
      keyed
      fallback={
        <Show
          when={query().isError}
          fallback={
            <div class="mail-composer-loading" aria-busy="true">
              <Spinner size={16} label={t("loading")} />
            </div>
          }
        >
          {props.chrome(t("newMessage"), null)}
          <div class="mail-composer-body">
            <ErrorState
              size="sm"
              title={t("draftFailed")}
              description={
                query().error instanceof ApiError && (query().error as ApiError).status === 404
                  ? t("draftGone")
                  : t("offline")
              }
              onRetry={() => void query().refetch()}
            />
          </div>
        </Show>
      }
    >
      {(draft) => <ComposerForm {...props} initial={draft} refetch={() => query().refetch()} />}
    </Show>
  )
}

const ComposerForm = (
  props: ComposerProps & { readonly initial: Draft; readonly refetch: () => Promise<unknown> },
) => {
  const { context, host, t, accounts } = useMail()
  const client = context.queryClient
  const draft = () => client.getQueryData<Draft>(keys.draft(props.draftId)) ?? props.initial
  const [current, setCurrent] = createSignal(draft(), { equals: false })
  // The cached draft, followed: a send, an undo or another tab changes its state.
  const hash = hashKey(keys.draft(props.draftId))
  onCleanup(
    client.getQueryCache().subscribe((event) => {
      if (event.type !== "updated" || event.query.queryHash !== hash) return
      const cached = client.getQueryData<Draft>(keys.draft(props.draftId))
      if (cached === undefined) return
      setCurrent(cached)
      // A change made elsewhere reaches a form with nothing unsaved; unsaved edits win.
      if (latest !== saved) return
      const remote = fieldsOf(cached)
      if (JSON.stringify(remote) === JSON.stringify(saved)) return
      saved = remote
      latest = remote
      setFields(remote)
      if (remote.cc.length > 0 || remote.bcc.length > 0) setCopies(true)
    }),
  )
  const initial = fieldsOf(props.initial)
  const [fields, setFields] = createSignal<Fields>(initial)
  const [pending, setPending] = createSignal({ to: "", cc: "", bcc: "" })
  const [copies, setCopies] = createSignal(initial.cc.length > 0 || initial.bcc.length > 0)
  const [saveState, setSaveState] = createSignal<SaveState>("saved")
  const [sending, setSending] = createSignal(false)
  const [error, setError] = createSignal<string | null>(null)
  const [uploads, setUploads] = createSignal<ReadonlyArray<Upload>>([])
  let saved: Fields = initial
  let latest: Fields = initial
  let version = 0
  // Set before the first await, so a second Ctrl+Enter in the same moment does not send again.
  let sendingNow = false
  let fileInput: HTMLInputElement | undefined
  const editable = () => isEditable(current().state)
  const limits = () => accounts().data?.limits

  const save = async (): Promise<boolean> => {
    const next = latest
    if (next === saved) return true
    const at = version
    setSaveState("saving")
    try {
      const answer = await send<{ draft: Draft }>(host, "PATCH", `/drafts/${props.draftId}`, next)
      saved = next
      client.setQueryData(keys.draft(props.draftId), answer.draft)
      if (version === at) setSaveState("saved")
      return true
    } catch (failure) {
      setSaveState("failed")
      if (failure instanceof ApiError && failure.code === "not_editable") {
        setError(t("notEditable"))
        void props.refetch()
      }
      return false
    }
  }
  // Saves a moment after typing stops; a failed save is tried again while it can still change.
  let timer = 0
  createEffect(() => {
    const next = fields()
    const state = saveState()
    clearTimeout(timer)
    if (!editable() || next === saved) return
    timer = window.setTimeout(
      () => void save(),
      state === "failed" ? RETRY_DELAY_MS : SAVE_DELAY_MS,
    )
  })
  // Leaving with unsaved changes asks first; closing the composer some other way still saves.
  const warn = (event: BeforeUnloadEvent) => {
    if (saveState() !== "saved" || uploads().some((upload) => upload.error === null))
      event.preventDefault()
  }
  addEventListener("beforeunload", warn)
  onCleanup(() => {
    clearTimeout(timer)
    removeEventListener("beforeunload", warn)
    if (latest !== saved) saveOnLeave(host, props.draftId, latest)
  })

  const change = (patch: Partial<Fields>) => {
    version++
    const next = { ...fields(), ...patch }
    latest = next
    setFields(next)
    setSaveState("dirty")
    setError(null)
  }
  const used = () => current().attachments.reduce((sum, attachment) => sum + attachment.size, 0)
  const attach = (files: FileList | null) => {
    const limit = limits()
    if (files === null || limit === undefined) return
    let room =
      limit.attachmentBytes - used() - uploads().reduce((sum, upload) => sum + upload.size, 0)
    for (const file of files) {
      const key = crypto.randomUUID()
      const tooLarge = t("tooLarge", { limit: fileSize(limit.attachmentBytes, context.locale) })
      if (file.size > room) {
        setUploads((list) => [
          ...list,
          { key, name: file.name, size: 0, progress: 0, error: tooLarge, abort: () => {} },
        ])
        continue
      }
      room -= file.size
      const update = (patch: Partial<Upload>) =>
        setUploads((list) =>
          list.map((upload) => (upload.key === key ? { ...upload, ...patch } : upload)),
        )
      const started = uploadFile(host, props.draftId, file, (progress) => update({ progress }))
      setUploads((list) => [
        ...list,
        { key, name: file.name, size: file.size, progress: 0, error: null, abort: started.abort },
      ])
      started.done.then(
        async () => {
          await props.refetch()
          setUploads((list) => list.filter((upload) => upload.key !== key))
        },
        (failure: unknown) => {
          const message = uploadError(failure, limit.attachmentBytes, t, context.locale)
          if (message === null) setUploads((list) => list.filter((upload) => upload.key !== key))
          else update({ error: message, size: 0 })
        },
      )
    }
  }
  const removeAttachment = async (id: string) => {
    try {
      await send(host, "DELETE", `/drafts/${props.draftId}/attachments/${id}`)
      await props.refetch()
    } catch {
      host.toast.error(t("removeFileFailed"))
    }
  }
  const switchAccount = async (accountId: string) => {
    if (accountId === current().accountId) return
    try {
      const id = await changeAccount(host, props.draftId, accountId, fields())
      saved = latest
      props.onReplaced(id)
    } catch {
      host.toast.error(t("changeAccountFailed"))
    }
  }
  const sendNow = async () => {
    const limit = limits()
    if (limit === undefined || !editable() || sendingNow) return
    const ready = readyToSend(
      fields(),
      pending(),
      limit,
      uploads().some((upload) => upload.error === null),
      t,
    )
    if ("error" in ready) return setError(ready.error)
    setPending({ to: "", cc: "", bcc: "" })
    if (ready.fields !== fields()) {
      version++
      latest = ready.fields
      setFields(ready.fields)
    }
    sendingNow = true
    setSending(true)
    try {
      if (!(await save())) return setError(t("saveBeforeSend"))
      const queued = await sendDraft(host, client, props.draftId, t)
      props.onQueued(queued)
      props.onDone()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t("sendFailed"))
    } finally {
      sendingNow = false
      setSending(false)
    }
  }
  const discard = async () => {
    try {
      await send(host, "DELETE", `/drafts/${props.draftId}`)
      saved = latest
      void client.invalidateQueries({ queryKey: keys.drafts })
      host.toast.success(t("discarded"))
      props.onDone()
    } catch {
      host.toast.error(t("discardFailed"))
    }
  }
  const undo = async () => {
    try {
      await send(host, "POST", `/drafts/${props.draftId}/undo`)
      await props.refetch()
    } catch {
      host.toast.error(t("tooLate"))
    }
  }
  const status = () => (
    <output class="mail-save" aria-live="polite">
      {saveState() === "saving" ? (
        <>
          <Spinner size={12} />
          {t("saving")}
        </>
      ) : saveState() === "failed" && editable() ? (
        <span class="mail-danger">{t("notSavedRetrying")}</span>
      ) : saveState() === "dirty" || saveState() === "failed" ? (
        t("unsaved")
      ) : (
        <>
          <Check size={12} aria-hidden="true" />
          {t("saved")}
        </>
      )}
    </output>
  )
  const title = () => (fields().subject.trim() === "" ? t("newMessage") : fields().subject)
  const accountOptions = () =>
    (accounts().data?.accounts ?? []).map((account) => ({
      value: account.id,
      label:
        account.displayName === "" ? account.email : `${account.displayName} <${account.email}>`,
    }))
  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Ctrl+Enter sends from any field
    <form
      class="mail-composer-form"
      aria-label={title()}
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
      {props.chrome(title(), status())}
      <div class="mail-composer-body">
        <StateNotice draft={current()} onUndo={() => void undo()} />
        <fieldset class="mail-composer-fields" disabled={!editable()}>
          <legend class="mail-sr">{t("recipientsAndSubject")}</legend>
          <Show when={accountOptions().length > 1}>
            <Select
              size="sm"
              label={t("from")}
              options={accountOptions()}
              value={current().accountId}
              disabled={current().attachments.length > 0 || current().mode !== null}
              onChange={(value) => void switchAccount(value)}
            />
          </Show>
          <RecipientField
            label={t("to")}
            value={fields().to}
            onChange={(to) => change({ to })}
            pending={pending().to}
            onPending={(to) => setPending((value) => ({ ...value, to }))}
            autofocus={fields().to.length === 0}
          />
          <Show
            when={copies()}
            fallback={
              <button type="button" class="mail-text-button" onClick={() => setCopies(true)}>
                {t("addCcBcc")}
              </button>
            }
          >
            <RecipientField
              label={t("cc")}
              value={fields().cc}
              onChange={(cc) => change({ cc })}
              pending={pending().cc}
              onPending={(cc) => setPending((value) => ({ ...value, cc }))}
            />
            <RecipientField
              label={t("bcc")}
              value={fields().bcc}
              onChange={(bcc) => change({ bcc })}
              pending={pending().bcc}
              onPending={(bcc) => setPending((value) => ({ ...value, bcc }))}
            />
          </Show>
          <input
            class="mail-subject"
            aria-label={t("subject")}
            placeholder={t("subject")}
            dir="auto"
            maxLength={998}
            value={fields().subject}
            onInput={(event) =>
              change({ subject: event.currentTarget.value.replace(/[\r\n]/g, " ") })
            }
          />
        </fieldset>
        <textarea
          class="mail-text"
          aria-label={t("messageText")}
          dir="auto"
          value={fields().text}
          readOnly={!editable()}
          ref={(element) => {
            if (fields().to.length > 0) queueMicrotask(() => element.focus())
          }}
          onInput={(event) => change({ text: event.currentTarget.value })}
        />
        <Show when={current().attachments.length > 0 || uploads().length > 0}>
          <ul class="mail-files-list" aria-label={t("attachments")}>
            <For each={current().attachments}>
              {(attachment) => (
                <li class="mail-file">
                  <FileText size={16} aria-hidden="true" />
                  <span class="mail-file-name" dir="auto">
                    {attachment.filename}
                  </span>
                  <span class="mail-muted">{fileSize(attachment.size, context.locale)}</span>
                  <Show when={editable()}>
                    <IconButton
                      size="sm"
                      variant="ghost"
                      icon={X}
                      label={t("removeFile", { name: attachment.filename })}
                      onClick={() => void removeAttachment(attachment.id)}
                    />
                  </Show>
                </li>
              )}
            </For>
            <For each={uploads()}>
              {(upload) => (
                <li class="mail-file mail-upload">
                  <Paperclip size={16} aria-hidden="true" />
                  <span class="mail-file-name" dir="auto">
                    {upload.name}
                  </span>
                  <Show
                    when={upload.error === null}
                    fallback={
                      <span class="mail-danger" role="alert">
                        {upload.error}
                      </span>
                    }
                  >
                    <progress
                      class="mail-progress"
                      max={100}
                      value={Math.round(upload.progress * 100)}
                      aria-label={t("uploading", { name: upload.name })}
                    />
                  </Show>
                  <IconButton
                    size="sm"
                    variant="ghost"
                    icon={X}
                    label={
                      upload.error === null
                        ? t("cancelUpload", { name: upload.name })
                        : t("dismiss")
                    }
                    onClick={() => {
                      upload.abort()
                      setUploads((list) => list.filter((other) => other.key !== upload.key))
                    }}
                  />
                </li>
              )}
            </For>
          </ul>
        </Show>
        <Show when={error()}>
          <p class="mail-error" role="alert">
            <CircleAlert size={16} aria-hidden="true" />
            {error()}
          </p>
        </Show>
      </div>
      <div class="mail-composer-foot">
        <Show when={editable()}>
          <Button
            type="submit"
            variant="primary"
            icon={Send}
            loading={sending()}
            aria-keyshortcuts="Control+Enter Meta+Enter"
          >
            {current().state === "draft" ? t("send") : t("sendAgain")}
          </Button>
          <input
            ref={(node) => (fileInput = node)}
            type="file"
            multiple
            hidden
            onChange={(event) => {
              attach(event.currentTarget.files)
              event.currentTarget.value = ""
            }}
          />
          <IconButton
            variant="ghost"
            icon={Paperclip}
            label={t("attachFiles")}
            onClick={() => fileInput?.click()}
          />
        </Show>
        <Show when={limits() !== undefined && used() > 0}>
          <span class="mail-muted mail-room">
            {t("attachmentRoom", {
              used: fileSize(used(), context.locale),
              limit: fileSize(limits()?.attachmentBytes ?? 0, context.locale),
            })}
          </span>
        </Show>
        <span class="mail-grow" />
        <Show when={editable() || current().state === "sent"}>
          <IconButton
            variant="ghost"
            icon={Trash2}
            label={t("discard")}
            onClick={() => void discard()}
          />
        </Show>
      </div>
    </form>
  )
}

/** The composer as a window at the bottom of the page, beside the list on wide screens. */
export const DockedComposer = (props: {
  readonly draftId: string
  readonly onReplaced: (draftId: string) => void
  readonly onClose: () => void
  readonly onQueued: (draft: Draft) => void
  readonly onFull: () => void
}) => {
  const { t } = useMail()
  const [minimised, setMinimised] = createSignal(false)
  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Escape closes the window from any of its fields
    <section
      class="mail-dock"
      data-minimised={minimised() || undefined}
      aria-label={t("composerWindow")}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault()
          props.onClose()
        }
      }}
    >
      <Composer
        draftId={props.draftId}
        onReplaced={props.onReplaced}
        onDone={props.onClose}
        onQueued={props.onQueued}
        chrome={(title, status) => (
          <div class="mail-dock-bar">
            <h2 class="mail-dock-title" dir="auto">
              {title}
            </h2>
            {status}
            <IconButton
              size="sm"
              variant="ghost"
              icon={Minus}
              label={minimised() ? t("restore") : t("minimise")}
              onClick={() => setMinimised((value) => !value)}
            />
            <IconButton
              size="sm"
              variant="ghost"
              icon={Maximize2}
              label={t("openFull")}
              onClick={() => props.onFull()}
            />
            <IconButton
              size="sm"
              variant="ghost"
              icon={X}
              label={t("closeComposer")}
              onClick={() => props.onClose()}
            />
          </div>
        )}
      />
    </section>
  )
}

const DRAFT_TONE: Readonly<Record<DraftState, "neutral" | "info" | "warning" | "danger">> = {
  unknown: "warning",
  failed: "danger",
  queued: "info",
  sending: "info",
  draft: "neutral",
  sent: "neutral",
}

/** Drafts and the outbox: what is being written, waiting to leave, failed, or of unknown fate. */
export const OutboxList = (props: { readonly onOpen: (draft: Draft) => void }) => {
  const { context, host, t } = useMail()
  const drafts = createQuery(context, () => draftsQuery(host))
  return (
    <Show
      when={drafts().data}
      fallback={
        <Show
          when={drafts().isError}
          fallback={
            <div class="mail-loading" aria-busy="true">
              <Spinner size={16} label={t("loading")} />
            </div>
          }
        >
          <div class="mail-pad">
            <ErrorState
              size="sm"
              title={t("draftsFailed")}
              onRetry={() => void drafts().refetch()}
            />
          </div>
        </Show>
      }
    >
      {(list) => (
        <Show
          when={list().length > 0}
          fallback={
            <div class="mail-pad">
              <EmptyState
                size="sm"
                icon={FileText}
                title={t("noDrafts")}
                description={t("noDraftsBody")}
              />
            </div>
          }
        >
          <div class="mail-list-scroll">
            <ul class="mail-outbox" aria-label={t("outbox")}>
              <For each={outboxOrder(list())}>
                {(draft) => (
                  <li>
                    <button
                      type="button"
                      class="mail-outbox-row"
                      onClick={() => props.onOpen(draft)}
                    >
                      <span class="mail-row-top">
                        <Badge tone={DRAFT_TONE[draft.state]}>
                          {t(`draft_${draft.state}` satisfies TextKey)}
                        </Badge>
                        <span class="mail-row-people" dir="auto">
                          {draft.subject.trim() === "" ? t("noSubject") : draft.subject}
                        </span>
                        <time class="mail-row-meta" dateTime={draft.updatedAt}>
                          {listDate(draft.updatedAt, context.locale, context.timeZone)}
                        </time>
                      </span>
                      <span class="mail-row-snippet mail-row-line" dir="auto">
                        {t("toNames", {
                          names:
                            [...draft.to, ...draft.cc].map(nameOf).join(", ") || t("noRecipients"),
                        })}
                      </span>
                      <Show when={draft.state === "failed" || draft.state === "unknown"}>
                        <span class="mail-row-line mail-danger">
                          {draft.state === "failed" ? t("failedShort") : t("unknownShort")}
                        </span>
                      </Show>
                    </button>
                  </li>
                )}
              </For>
            </ul>
          </div>
        </Show>
      )}
    </Show>
  )
}
