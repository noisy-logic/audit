/**
 * Drafts and messages written here, until they leave: what is being written, waiting to leave,
 * failed, or of unknown fate. The mail page shows it without loading the composer.
 */
import { Badge } from "@audit/kit/badge"
import { ErrorState } from "@audit/kit/empty"
import { Spinner } from "@audit/kit/spinner"
import { FileText } from "lucide-solid"
import { For, Show } from "solid-js"
import { draftsQuery } from "./api.ts"
import { createQuery, useMail } from "./app.tsx"
import { listDate, nameOf } from "./format.ts"
import type { TextKey } from "./i18n.ts"
import { outboxOrder } from "./model.ts"
import { Quiet } from "./quiet.tsx"
import type { Draft, DraftState } from "./types.ts"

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
              <Quiet icon={FileText} title={t("noDrafts")} text={t("noDraftsBody")} />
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
