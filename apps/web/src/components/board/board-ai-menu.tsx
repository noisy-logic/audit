import { useState } from "react"
import { Trans, useLingui } from "@lingui/react/macro"
import { Sparkles } from "lucide-react"
import type { AiProposalId, BoardId } from "@audit/domain/ids"
import { Button } from "@audit/ui/button.tsx"
import { Spinner } from "@audit/ui/spinner.tsx"
import { ProposalCard } from "../ai/assistant-parts.tsx"
import { useAiAction } from "../ai/ai-text-dialog.tsx"
import { ErrorMessage } from "../feedback.tsx"
import { MarkdownText } from "../rich-text/rich-text.tsx"

export interface TriageResult {
  readonly text: string
  readonly proposals: ReadonlyArray<AiProposalId>
}

export interface TriageState {
  readonly pending: boolean
  readonly error: unknown
  readonly isError: boolean
  readonly result: TriageResult | null
  readonly run: () => void
  readonly dismiss: () => void
}

/** Backlog triage state, shared by the toolbar button and the result panel. */
export function useTriage(boardId: BoardId): TriageState {
  const action = useAiAction()
  const [result, setResult] = useState<TriageResult | null>(null)
  return {
    pending: action.isPending,
    error: action.error,
    isError: action.isError,
    result,
    run: () =>
      action.mutate(
        { surface: "board", action: "triage", boardId },
        {
          onSuccess: (data) => setResult({ text: data.text ?? "", proposals: data.proposals }),
        },
      ),
    dismiss: () => setResult(null),
  }
}

/** Toolbar trigger. Suggested changes arrive as proposals and are applied only after approval. */
export function TriageButton({ triage }: { readonly triage: TriageState }) {
  const { t } = useLingui()
  return (
    <Button
      variant="outline"
      disabled={triage.pending}
      aria-busy={triage.pending}
      aria-label={t`Triage backlog`}
      onClick={triage.run}
    >
      {triage.pending ? <Spinner /> : <Sparkles aria-hidden="true" />}
      <span className="max-lg:sr-only">{t`Triage backlog`}</span>
    </Button>
  )
}

/** Result panel, rendered in its own row below the toolbar. Renders nothing when idle. */
export function TriageResultPanel({ triage }: { readonly triage: TriageState }) {
  const { t } = useLingui()
  const { result } = triage
  if (!triage.isError && result === null) return null
  return (
    <div className="mb-3 max-h-[40vh] shrink-0 space-y-3 overflow-y-auto">
      {triage.isError ? <ErrorMessage error={triage.error} onRetry={triage.run} /> : null}
      {result === null ? null : (
        <section
          aria-label={t`Backlog triage`}
          className="space-y-3 rounded-lg border border-hairline bg-surface p-4"
        >
          <h2 className="flex items-center gap-2 text-base font-semibold text-fg-strong">
            <Sparkles aria-hidden="true" className="size-4 text-fg-muted" />
            {t`Backlog triage`}
          </h2>
          {result.text === "" ? null : <MarkdownText markdown={result.text} className="text-sm" />}
          {result.proposals.length === 0 ? (
            <p className="text-sm text-fg-muted">
              <Trans>No changes suggested.</Trans>
            </p>
          ) : (
            result.proposals.map((proposalId) => (
              <ProposalCard key={proposalId} proposalId={proposalId} />
            ))
          )}
          <Button variant="ghost" size="sm" onClick={triage.dismiss}>
            <Trans>Dismiss</Trans>
          </Button>
        </section>
      )}
    </div>
  )
}
