/** Starting a message (new, reply, forward) and the undo after sending. */
import { useHost } from "@audit/component-sdk/web"
import { useQueryClient } from "@tanstack/react-query"
import { useCallback } from "react"
import { type AccountsAnswer, ApiError, keys, send } from "./api.ts"
import { useT } from "./i18n.ts"
import type { MailtoLink } from "./format.ts"
import type { ComposeMode, Draft } from "./types.ts"

export type StartDraft =
  | ({ readonly accountId: string } & Partial<MailtoLink>)
  | { readonly reply: { readonly messageId: string; readonly mode: ComposeMode } }

/** The signature block under a message, as mail clients mark it ("-- " on its own line). */
const signatureBlock = (signature: string) =>
  signature.trim() === "" ? "" : `\n\n-- \n${signature.trim()}`

/**
 * `start` creates a draft and opens it with `open`; `queued` shows the undo for a message that was
 * just sent, and opens it again when undone.
 */
export const useComposeFlow = (open: (draftId: string) => void) => {
  const host = useHost()
  const client = useQueryClient()
  const { t } = useT()

  const start = useCallback(
    async (input: StartDraft): Promise<void> => {
      try {
        const signatureOf = (accountId: string) =>
          client
            .getQueryData<AccountsAnswer>(keys.accounts)
            ?.accounts.find((account) => account.id === accountId)?.signature ?? ""
        const body =
          "accountId" in input
            ? {
                ...input,
                text: `${input.text ?? ""}${signatureBlock(signatureOf(input.accountId))}`,
              }
            : input
        let { draft } = await send<{ draft: Draft }>(host, "POST", "/drafts", body)
        const signature = signatureBlock(signatureOf(draft.accountId))
        if ("reply" in input && signature !== "") {
          ;({ draft } = await send<{ draft: Draft }>(host, "PATCH", `/drafts/${draft.id}`, {
            text: `${signature}${draft.text}`,
          }))
        }
        client.setQueryData(keys.draft(draft.id), draft)
        void client.invalidateQueries({ queryKey: keys.drafts })
        open(draft.id)
      } catch (error) {
        host.toast.error(
          error instanceof ApiError && error.code === "network"
            ? t("offline")
            : error instanceof ApiError && error.message !== ""
              ? error.message
              : t("composeFailed"),
        )
      }
    },
    [client, host, open, t],
  )

  const queued = useCallback(
    (draft: Draft) => {
      const seconds =
        draft.sendAt === null
          ? 0
          : Math.max(0, Math.round((new Date(draft.sendAt).getTime() - Date.now()) / 1000))
      host.toast.success(t("queuedToast", { count: seconds }), {
        label: t("undo"),
        run: () => {
          send(host, "POST", `/drafts/${draft.id}/undo`).then(
            () => {
              void client.invalidateQueries({ queryKey: keys.draft(draft.id) })
              void client.invalidateQueries({ queryKey: keys.drafts })
              host.toast.success(t("sendCancelled"))
              open(draft.id)
            },
            () => host.toast.error(t("tooLate")),
          )
        },
      })
    },
    [client, host, open, t],
  )

  return { start, queued }
}
