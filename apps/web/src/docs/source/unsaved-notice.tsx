/**
 * Shown outside source mode while the doc has source-mode edits that could not be saved: they are
 * kept (`setUnsavedSource`) until the person retries, copies or discards them. Retry writes them
 * the way source mode does (a version first, others' later edits merged in) without opening it.
 */
import type { DocId } from "@audit/domain/ids"
import {
  setUnsavedSource,
  subscribeUnsavedSource,
  unsavedSourceOf,
} from "@audit/web-core/docs/tabs"
import { t } from "@lingui/core/macro"
import { createSignal, onCleanup, Show } from "solid-js"
import type * as Y from "yjs"
import { UnsavedSourceActions } from "./unsaved-actions.tsx"

export const UnsavedSourceNotice = (props: { readonly docId: DocId; readonly ydoc: Y.Doc }) => {
  const [draft, setDraft] = createSignal(unsavedSourceOf(props.docId))
  onCleanup(subscribeUnsavedSource(() => setDraft(unsavedSourceOf(props.docId))))
  const [busy, setBusy] = createSignal(false)
  const [failed, setFailed] = createSignal(false)

  const retry = async () => {
    setBusy(true)
    setFailed(false)
    // Loaded on Retry only: the sync (y-tiptap, CodeMirror state) stays out of the docs route.
    const { retryUnsavedSource } = await import("@audit/web-core/docs/source/retry")
    const result = await retryUnsavedSource(props.docId, props.ydoc)
    setFailed(result === "failed")
    setBusy(false)
  }

  return (
    <Show when={draft()}>
      {(kept) => (
        <div
          role="alert"
          class="mb-4 flex flex-col gap-2 rounded-lg bg-danger-tint px-3 py-2 text-sm"
        >
          <p>
            {failed()
              ? t`Your source-mode changes are still not saved: a version of the document could not be saved first, or the Markdown cannot be saved. They are kept here.`
              : t`Your source-mode changes are not saved yet. They are kept here until you retry or discard them.`}
          </p>
          <UnsavedSourceActions
            text={() => kept().text}
            busy={busy()}
            onRetry={() => void retry()}
            onDiscard={() => setUnsavedSource(props.docId, null)}
          />
        </div>
      )}
    </Show>
  )
}
