/**
 * Source mode: the doc's Markdown in CodeMirror, kept in step with the shared document by
 * `startSourceSession`. Loaded on first use, so CodeMirror stays out of the docs route.
 */
import type { DocId } from "@audit/domain/ids"
import type { SourceSession, SourceSyncState } from "@audit/web-core/docs/source/session"
import type { TextStats } from "@audit/web-core/docs/stats"
import { t } from "@lingui/core/macro"
import { useQueryClient } from "@tanstack/solid-query"
import { createSignal, onCleanup, onMount, Show } from "solid-js"
import { UnsavedSourceActions } from "./unsaved-actions.tsx"
import type * as Y from "yjs"

const stateLabel = (state: SourceSyncState): string => {
  switch (state) {
    case "saved":
      return t`Markdown saved`
    case "pending":
      return t`Saving…`
    case "waiting":
      return t`Waiting for a co-editor to pause in this block…`
    case "snapshot":
      return t`Saving a version before the first change…`
    case "snapshot-failed":
      return t`A version could not be saved first, so your changes are not saved yet. They are kept; retrying…`
    default:
      return t`This Markdown cannot be saved yet. Fix it to save your changes.`
  }
}

export interface SourceViewProps {
  readonly docId: DocId
  readonly docTitle: () => string
  /** The shared document, after its first sync. */
  readonly ydoc: Y.Doc
  readonly writable: boolean
  readonly vimKeys: boolean
  /** Where the text was when the view switched, as a share of its height (0 to 1). */
  readonly place: number
  /** The doc's words and characters, for the status bar. */
  readonly onStats: (stats: TextStats) => void
}

const SourceView = (props: SourceViewProps) => {
  const queryClient = useQueryClient()
  const [state, setState] = createSignal<SourceSyncState>("saved")
  let host: HTMLDivElement | undefined
  let session: SourceSession | undefined
  let gone = false

  onMount(() => {
    void import("@audit/web-core/docs/source/session").then(({ startSourceSession }) => {
      if (gone || host === undefined) return
      session = startSourceSession({
        parent: host,
        docId: props.docId,
        ydoc: props.ydoc,
        writable: props.writable,
        vimKeys: props.vimKeys,
        queryClient,
        docTitle: props.docTitle,
        onState: setState,
        onStats: props.onStats,
      })
      // The same place in the text as in the view the person came from.
      const scroller = host.closest<HTMLElement>("[data-doc-scroll]")
      if (scroller !== null) {
        requestAnimationFrame(() => {
          scroller.scrollTop = props.place * (scroller.scrollHeight - scroller.clientHeight)
        })
      }
    })
  })
  onCleanup(() => {
    gone = true
    session?.destroy()
  })

  return (
    <div class="flex flex-col gap-2">
      <p aria-live="polite" class="text-xs text-fg-subtle" data-source-state={state()}>
        {stateLabel(state())}
      </p>
      <Show when={state() === "snapshot-failed"}>
        <UnsavedSourceActions
          text={() => session?.draftText() ?? ""}
          onRetry={() => session?.retry()}
          onDiscard={() => session?.discard()}
        />
      </Show>
      <div
        ref={(element) => {
          host = element
        }}
        data-source-editor=""
        class="min-h-96 rounded-lg border border-hairline font-mono text-sm [&_.cm-editor]:min-h-96 [&_.cm-focused]:outline-none [&_.cm-scroller]:font-mono"
      />
    </div>
  )
}

export default SourceView
