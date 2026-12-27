/**
 * Writing: recipients, subject and plain text, attachments with upload progress, saved as you
 * type, sent with a window to undo. Mail is written as plain text: the server sends what it is
 * given as is, and a plain message reads the same in every client. The interface draws the form;
 * this holds the rules and requests.
 */
import type { QueryClient } from "@tanstack/query-core"
import { ApiError, keys, type Limits, send } from "./api.ts"
import { fileSize, parseAddresses } from "./format.ts"
import type { MailHost } from "./host.ts"
import type { Translate } from "./i18n.ts"
import type { Draft, DraftState, Mailbox } from "./types.ts"

/** A save starts this long after typing stops. */
export const SAVE_DELAY_MS = 800
/** A failed save is tried again after this long, while the message can still change. */
export const RETRY_DELAY_MS = 5_000

export type SaveState = "saved" | "dirty" | "saving" | "failed"

export interface Fields {
  readonly to: ReadonlyArray<Mailbox>
  readonly cc: ReadonlyArray<Mailbox>
  readonly bcc: ReadonlyArray<Mailbox>
  readonly subject: string
  readonly text: string
}

export const fieldsOf = (draft: Draft): Fields => ({
  to: draft.to,
  cc: draft.cc,
  bcc: draft.bcc,
  subject: draft.subject,
  text: draft.text,
})

/** States in which the message can still be changed. */
export const isEditable = (state: DraftState): boolean =>
  state === "draft" || state === "failed" || state === "unknown"

/** Seconds left before a queued message leaves. */
export const secondsToSend = (draft: Draft, now: number): number =>
  Math.max(
    0,
    Math.ceil(((draft.sendAt === null ? now : new Date(draft.sendAt).getTime()) - now) / 1000),
  )

/** Saves the fields; the cached draft becomes the server's answer. */
export const saveDraft = async (
  host: MailHost,
  client: QueryClient,
  draftId: string,
  fields: Fields,
): Promise<void> => {
  const answer = await send<{ draft: Draft }>(host, "PATCH", `/drafts/${draftId}`, fields)
  client.setQueryData(keys.draft(draftId), answer.draft)
}

/**
 * Saves what was typed while the page goes away (closing the composer some other way): the
 * request outlives the page.
 */
export const saveOnLeave = (host: MailHost, draftId: string, fields: Fields): void => {
  void host.fetch(`/drafts/${draftId}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(fields),
    keepalive: true,
  })
}

/** Pending addresses typed in each recipient field, not yet turned into chips. */
export interface PendingRecipients {
  readonly to: string
  readonly cc: string
  readonly bcc: string
}

/**
 * What can be sent: the fields with the addresses still being typed added, or why not (an
 * address that does not parse, no recipient, too many, uploads still running).
 */
export const readyToSend = (
  fields: Fields,
  pending: PendingRecipients,
  limits: Limits,
  uploading: boolean,
  t: Translate,
): { readonly fields: Fields } | { readonly error: string } => {
  let next = fields
  for (const field of ["to", "cc", "bcc"] as const) {
    const text = pending[field]
    if (text.trim() === "") continue
    const { mailboxes, invalid } = parseAddresses(text)
    if (invalid.length > 0)
      return { error: t("invalidAddresses", { addresses: invalid.join(", ") }) }
    next = { ...next, [field]: [...next[field], ...mailboxes] }
  }
  const count = next.to.length + next.cc.length + next.bcc.length
  if (count === 0) return { error: t("noRecipientsError") }
  if (count > limits.recipients)
    return { error: t("tooManyRecipients", { count: limits.recipients }) }
  if (uploading) return { error: t("waitForUploads") }
  return { fields: next }
}

/** Queues a saved draft to send; resolves with the queued draft, or rejects with the reason. */
export const sendDraft = async (
  host: MailHost,
  client: QueryClient,
  draftId: string,
  t: Translate,
): Promise<Draft> => {
  try {
    const answer = await send<{ draft: Draft }>(host, "POST", `/drafts/${draftId}/send`)
    client.setQueryData(keys.draft(draftId), answer.draft)
    void client.invalidateQueries({ queryKey: keys.drafts })
    return answer.draft
  } catch (failure) {
    throw new Error(
      failure instanceof ApiError && failure.code === "network"
        ? t("sendOffline")
        : failure instanceof ApiError && failure.message !== ""
          ? failure.message
          : t("sendFailed"),
      { cause: failure },
    )
  }
}

/**
 * Moves the message to another account: a new draft there with the same fields, this one deleted.
 * Resolves with the new draft's id.
 */
export const changeAccount = async (
  host: MailHost,
  draftId: string,
  accountId: string,
  fields: Fields,
): Promise<string> => {
  const answer = await send<{ draft: Draft }>(host, "POST", "/drafts", { accountId, ...fields })
  await send(host, "DELETE", `/drafts/${draftId}`)
  return answer.draft.id
}

/** Sends one file with progress; `fetch` cannot report upload progress. */
export const uploadFile = (
  host: MailHost,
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

/**
 * What a failed upload says; `null` for one the person aborted, which simply goes. `limit` is
 * the attachment budget in bytes.
 */
export const uploadError = (
  failure: unknown,
  limit: number,
  t: Translate,
  locale: string,
): string | null => {
  if (failure instanceof ApiError && failure.code === "aborted") return null
  return failure instanceof ApiError && failure.code === "too_large"
    ? t("tooLarge", { limit: fileSize(limit, locale) })
    : failure instanceof ApiError && failure.code === "network"
      ? t("uploadOffline")
      : t("uploadFailed")
}
