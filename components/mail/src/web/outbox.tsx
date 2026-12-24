/** Drafts and the outbox: what is being written, waiting to leave, failed, or of unknown fate. */
import { EmptyState, useHost } from "@audit/component-sdk/web"
import { Badge } from "@audit/ui/badge.tsx"
import { Button } from "@audit/ui/button.tsx"
import { CircleAlert, FileText } from "lucide-react"
import { useDrafts } from "./api.ts"
import { listDate, nameOf } from "./format.ts"
import { type TextKey, useT } from "./i18n.ts"
import { errorText } from "./reader.tsx"
import type { Draft, DraftState } from "./types.ts"
import { Notice } from "./ui.tsx"

const ORDER: Readonly<Record<DraftState, number>> = {
  unknown: 0,
  failed: 1,
  queued: 2,
  sending: 3,
  draft: 4,
  sent: 5,
}

const TONE: Readonly<Record<DraftState, "default" | "secondary" | "outline" | "destructive">> = {
  unknown: "destructive",
  failed: "destructive",
  queued: "secondary",
  sending: "secondary",
  draft: "outline",
  sent: "outline",
}

export function OutboxList({ onOpen }: { readonly onOpen: (draft: Draft) => void }) {
  const host = useHost()
  const { t, locale } = useT()
  const drafts = useDrafts(host)
  if (drafts.isPending)
    return <p className="x:m-0 x:p-4 x:text-sm x:text-fg-muted">{t("loading")}</p>
  if (drafts.isError)
    return (
      <div className="x:p-3">
        <Notice
          tone="danger"
          announce="alert"
          icon={CircleAlert}
          title={t("draftsFailed")}
          actions={
            <Button size="sm" variant="outline" onClick={() => void drafts.refetch()}>
              {t("retry")}
            </Button>
          }
        >
          {errorText(drafts.error, t)}
        </Notice>
      </div>
    )
  if (drafts.data.length === 0)
    return (
      <div className="x:p-6">
        <EmptyState
          icon={FileText}
          title={t("noDrafts")}
          description={t("noDraftsBody")}
          size="sm"
        />
      </div>
    )
  const sorted = drafts.data.toSorted(
    (a, b) => ORDER[a.state] - ORDER[b.state] || b.updatedAt.localeCompare(a.updatedAt),
  )
  return (
    <ul
      aria-label={t("outbox")}
      className="x:m-0 x:min-h-0 x:flex-1 x:list-none x:overflow-y-auto x:p-0"
    >
      {sorted.map((draft) => (
        <li key={draft.id} className="x:border-b x:border-hairline">
          <button
            type="button"
            onClick={() => onOpen(draft)}
            className="x:flex x:w-full x:cursor-pointer x:flex-col x:gap-1 x:px-3 x:py-2.5 x:text-start x:outline-none x:hover:bg-tint x:focus-visible:outline-2 x:focus-visible:-outline-offset-2 x:focus-visible:outline-focus"
          >
            <span className="x:flex x:items-center x:gap-2">
              <Badge variant={TONE[draft.state]}>
                {t(`draft_${draft.state}` satisfies TextKey)}
              </Badge>
              <span className="x:min-w-0 x:flex-1 x:truncate x:text-sm x:font-medium x:text-fg-strong">
                {draft.subject.trim() === "" ? t("noSubject") : draft.subject}
              </span>
              <time dateTime={draft.updatedAt} className="x:shrink-0 x:text-xs x:text-fg-muted">
                {listDate(draft.updatedAt, locale, host.timezone)}
              </time>
            </span>
            <span className="x:min-w-0 x:truncate x:text-sm x:text-fg-muted">
              {t("toNames", {
                names: [...draft.to, ...draft.cc].map(nameOf).join(", ") || t("noRecipients"),
              })}
            </span>
            {(draft.state === "failed" || draft.state === "unknown") && (
              <span className="x:text-xs x:text-danger">
                {draft.state === "failed" ? t("failedShort") : t("unknownShort")}
              </span>
            )}
          </button>
        </li>
      ))}
    </ul>
  )
}
