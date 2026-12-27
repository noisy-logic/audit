/**
 * Source-mode edits that could not be saved: they are kept (see `setUnsavedSource`) until the
 * person retries, copies or explicitly discards them.
 */
import { Trans, useLingui } from "@lingui/react/macro"
import { useState } from "react"
import type * as Y from "yjs"
import type { DocId } from "@audit/domain/ids"
import { Button } from "@audit/ui/button.tsx"
import { retryUnsavedSource } from "@audit/web-core/docs/source/retry"
import { useCopyText } from "../actions/shared.ts"
import { setUnsavedSource } from "@audit/web-core/docs/tabs"
import { useUnsavedSource } from "./doc-tabs.ts"

/** Retry, Copy the text, and Discard (asked twice, so it is never a slip). */
export const UnsavedSourceActions = ({
  text,
  onRetry,
  onDiscard,
  busy,
}: {
  readonly text: () => string
  readonly onRetry: () => void
  readonly onDiscard: () => void
  readonly busy?: boolean
}) => {
  const { t } = useLingui()
  const copy = useCopyText()
  const [confirming, setConfirming] = useState(false)
  return (
    <div className="flex flex-wrap gap-2">
      <Button size="sm" onClick={onRetry} disabled={busy === true}>
        <Trans>Retry</Trans>
      </Button>
      <Button size="sm" variant="outline" onClick={() => copy(text(), t`Text copied`)}>
        <Trans>Copy the text</Trans>
      </Button>
      {confirming ? (
        <Button
          size="sm"
          variant="destructive"
          onClick={() => {
            setConfirming(false)
            onDiscard()
          }}
        >
          <Trans>Discard my changes for good</Trans>
        </Button>
      ) : (
        <Button size="sm" variant="ghost" onClick={() => setConfirming(true)}>
          <Trans>Discard</Trans>
        </Button>
      )}
    </div>
  )
}

/**
 * Shown outside source mode when the doc has kept source-mode edits. Retry writes them the way
 * source mode does (a version first, others' later edits merged in), without opening it.
 */
export const UnsavedSourceNotice = ({ docId, ydoc }: { docId: DocId; ydoc: Y.Doc }) => {
  const draft = useUnsavedSource(docId)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  if (draft === null) return null

  const retry = async () => {
    setBusy(true)
    setFailed(false)
    const result = await retryUnsavedSource(docId, ydoc)
    setFailed(result === "failed")
    setBusy(false)
  }

  return (
    <div
      role="alert"
      className="border-danger/40 bg-danger/5 mb-3 space-y-2 rounded-md border p-3 text-sm"
    >
      <p>
        {failed ? (
          <Trans>
            Your source-mode changes are still not saved: a version of the document could not be
            saved first, or the Markdown cannot be saved. They are kept here.
          </Trans>
        ) : (
          <Trans>
            Your source-mode changes are not saved yet. They are kept here until you retry or
            discard them.
          </Trans>
        )}
      </p>
      <UnsavedSourceActions
        text={() => draft.text}
        busy={busy}
        onRetry={() => void retry()}
        onDiscard={() => setUnsavedSource(docId, null)}
      />
    </div>
  )
}
