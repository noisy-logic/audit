import { useState } from "react"
import { Trans, useLingui } from "@lingui/react/macro"
import { Sparkles, X } from "lucide-react"
import type { AiProposalId, ChannelId } from "@audit/domain/ids"
import { Button } from "@audit/ui/button.tsx"
import { Spinner } from "@audit/ui/spinner.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "@audit/ui/tooltip.tsx"
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@audit/ui/menu.tsx"
import { useCopyText } from "../actions/shared.ts"
import { ProposalCard } from "../ai/assistant-parts.tsx"
import { useAiAction } from "../ai/ai-text-dialog.tsx"
import { ErrorMessage } from "../feedback.tsx"
import { MarkdownText } from "../rich-text/rich-text.tsx"

type AiKind = "summary" | "draft"

interface AiReply {
  readonly kind: AiKind
  readonly text: string
  readonly proposals: ReadonlyArray<AiProposalId>
}

export interface ChannelAiState {
  readonly pending: AiKind | null
  readonly error: unknown
  readonly reply: AiReply | null
  readonly summarise: () => void
  readonly draft: () => void
  readonly dismiss: () => void
}

/**
 * The channel's AI actions. A summary shows as an AI reply above the composer; a drafted reply
 * goes straight into the composer. Changes the AI suggests arrive as approval cards with either.
 */
export function useChannelAi(
  channelId: ChannelId,
  onDraft: (text: string) => void,
): ChannelAiState {
  const action = useAiAction()
  const [pending, setPending] = useState<AiKind | null>(null)
  const [reply, setReply] = useState<AiReply | null>(null)
  const run = (kind: AiKind) => {
    setPending(kind)
    setReply(null)
    action.mutate(
      {
        surface: "chat",
        action: kind === "summary" ? "summarize_channel" : "draft_reply",
        channelId,
      },
      {
        onSuccess: (data) => {
          const text = data.text ?? ""
          if (kind === "draft") onDraft(text)
          if (kind === "summary" || data.proposals.length > 0) {
            setReply({ kind, text: kind === "summary" ? text : "", proposals: data.proposals })
          }
        },
        onSettled: () => setPending(null),
      },
    )
  }
  return {
    pending,
    error: action.isError ? action.error : null,
    reply,
    summarise: () => run("summary"),
    draft: () => run("draft"),
    dismiss: () => {
      setReply(null)
      action.reset()
    },
  }
}

/** The header's AI button and menu. */
export function ChannelAiMenu({ ai }: { readonly ai: ChannelAiState }) {
  const { t } = useLingui()
  return (
    <Menu>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="text-fg-muted"
                  aria-label={t`AI actions`}
                  disabled={ai.pending !== null}
                />
              }
            />
          }
        >
          {ai.pending === null ? <Sparkles aria-hidden /> : <Spinner />}
        </TooltipTrigger>
        <TooltipContent>{t`AI actions`}</TooltipContent>
      </Tooltip>
      <MenuContent align="end">
        <MenuItem onClick={ai.summarise}>
          <Trans>Summarise unread messages</Trans>
        </MenuItem>
        <MenuItem onClick={ai.draft}>
          <Trans>Draft a reply</Trans>
        </MenuItem>
      </MenuContent>
    </Menu>
  )
}

/**
 * The AI's answer in the conversation, above the composer: the summary (or a note that a draft
 * is in the composer), any changes it proposes as approval cards, and Copy and Dismiss.
 */
export function ChannelAiReply({ ai }: { readonly ai: ChannelAiState }) {
  const { t } = useLingui()
  const copy = useCopyText()
  if (ai.pending === null && ai.reply === null && ai.error === null) return null
  return (
    <section
      aria-label={t`AI reply`}
      className="mx-3 mb-2 max-h-[40dvh] overflow-y-auto rounded-lg border border-line bg-elevated md:mx-4"
    >
      <div className="flex items-center gap-2 border-b border-hairline px-3 py-1.5">
        <Sparkles className="size-4 shrink-0 text-accent" aria-hidden />
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium text-fg-strong">
          {ai.pending === "summary" || ai.reply?.kind === "summary" ? (
            <Trans>Summary of unread messages</Trans>
          ) : (
            <Trans>Drafted reply</Trans>
          )}
        </h2>
        {ai.reply !== null && ai.reply.text !== "" ? (
          <Button
            variant="ghost"
            size="xs"
            onClick={() => copy(ai.reply?.text ?? "", t`Text copied`)}
          >
            <Trans>Copy</Trans>
          </Button>
        ) : null}
        <Button variant="ghost" size="icon-xs" aria-label={t`Dismiss`} onClick={ai.dismiss}>
          <X aria-hidden />
        </Button>
      </div>
      <div className="space-y-3 px-3 py-2 text-base" aria-live="polite">
        {ai.pending === null ? null : (
          <p className="flex items-center gap-2 text-sm text-fg-muted">
            <Spinner />
            {ai.pending === "summary" ? (
              <Trans>Reading the unread messages…</Trans>
            ) : (
              <Trans>Writing a reply…</Trans>
            )}
          </p>
        )}
        {ai.error === null ? null : <ErrorMessage error={ai.error} />}
        {ai.reply === null ? null : (
          <>
            {ai.reply.kind === "summary" ? (
              ai.reply.text === "" ? (
                <p className="text-sm text-fg-muted">
                  <Trans>Nothing to summarise: you are up to date.</Trans>
                </p>
              ) : (
                <MarkdownText markdown={ai.reply.text} />
              )
            ) : (
              <p className="text-sm text-fg-muted">
                <Trans>The draft is in the message box. Edit it before you send.</Trans>
              </p>
            )}
            {ai.reply.proposals.map((proposalId) => (
              <ProposalCard key={proposalId} proposalId={proposalId} />
            ))}
          </>
        )}
      </div>
    </section>
  )
}
