import { useState } from "react"
import { Trans, useLingui } from "@lingui/react/macro"
import { useMutation, useQuery } from "@tanstack/react-query"
import type { AiActionInput } from "@audit/domain/ai/schema"
import { Button } from "@audit/ui/button.tsx"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@audit/ui/dialog.tsx"
import { callApi } from "@audit/web-core/api"
import { aiStatusQuery } from "@audit/web-core/ai"
import { AnswerText, answerAsText } from "./generated/answer.tsx"

/** Runs a one-shot AI action (`POST /api/ai/actions`). Results are read by the caller. */
export const useAiAction = () =>
  useMutation({
    mutationFn: (input: AiActionInput) => callApi((api) => api.ai.action({ payload: input })),
  })

/**
 * Shows generated text with Copy and, when the caller can apply it, Insert. A summary may hold
 * generated blocks; Copy and Insert always take its text version, plain Markdown with its links.
 */
export function AiTextDialog({
  open,
  onOpenChange,
  title,
  text,
  onInsert,
}: {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly title: string
  readonly text: string
  readonly onInsert?: ((text: string) => void) | undefined
}) {
  const { t } = useLingui()
  const status = useQuery(aiStatusQuery)
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle")

  const copyText = async () => {
    try {
      await navigator.clipboard.writeText(await answerAsText(text))
      setCopy("copied")
    } catch {
      setCopy("failed")
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <div className="max-h-[60vh] overflow-y-auto rounded-md border border-hairline bg-recessed/40 p-3 text-sm">
          {text === "" ? (
            <Trans>No result.</Trans>
          ) : (
            <AnswerText text={text} generative={status.data?.generativeUi ?? false} />
          )}
        </div>
        <output aria-live="polite" className="text-sm text-fg-muted">
          {copy === "copied" ? t`Copied.` : null}
          {copy === "failed" ? t`Copy failed. Select the text and copy it manually.` : null}
        </output>
        <DialogFooter>
          <Button variant="outline" onClick={() => void copyText()}>
            <Trans>Copy</Trans>
          </Button>
          {onInsert === undefined ? null : (
            <Button
              onClick={() => {
                void answerAsText(text).then((plain) => {
                  onInsert(plain)
                  onOpenChange(false)
                })
              }}
            >
              <Trans>Insert</Trans>
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
