/**
 * Source mode (`startSourceSession`): the doc's Markdown in CodeMirror, shown once the shared
 * document finished its first sync. Loaded on first use, so CodeMirror stays out of the app shell.
 */
import type { HocuspocusProvider } from "@hocuspocus/provider"
import { useLingui } from "@lingui/react/macro"
import { useQueryClient } from "@tanstack/react-query"
import { useEffect, useRef, useState } from "react"
import type * as Y from "yjs"
import type { DocId } from "@audit/domain/ids"
import {
  type SourceSession,
  type SourceSyncState,
  startSourceSession,
} from "@audit/web-core/docs/source/session"
import type { TextSurface } from "@audit/web-core/docs/text-surface"
import { UnsavedSourceActions } from "../unsaved-source.tsx"

export interface SourceEditorProps {
  readonly docId: DocId
  readonly docTitle: string
  readonly ydoc: Y.Doc
  readonly provider: HocuspocusProvider
  readonly writable: boolean
  readonly vimKeys: boolean
  readonly user: { readonly name: string; readonly color: string }
  /** Set to this editor while it is shown, for the header's Copy as Markdown and AI actions. */
  readonly surfaceRef?: { current: TextSurface | null } | undefined
}

export default function SourceEditor(props: SourceEditorProps) {
  const { t } = useLingui()
  const { docId, ydoc, provider, writable, vimKeys, user, surfaceRef } = props
  const queryClient = useQueryClient()
  const host = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<SourceSyncState>("saved")
  const session = useRef<SourceSession | null>(null)
  const [synced, setSynced] = useState(provider.isSynced)
  // Read by the completion when it runs; a rename does not rebuild the editor.
  const title = useRef(props.docTitle)
  useEffect(() => {
    title.current = props.docTitle
  })

  useEffect(() => {
    const mark = () => setSynced(true)
    provider.on("synced", mark)
    return () => {
      provider.off("synced", mark)
    }
  }, [provider])

  useEffect(() => {
    provider.setAwarenessField("user", user)
  }, [provider, user])

  useEffect(() => {
    const parent = host.current
    if (parent === null || !synced) return
    const started = startSourceSession({
      parent,
      docId,
      ydoc,
      writable,
      vimKeys,
      queryClient,
      docTitle: () => title.current,
      onState: setState,
      onSurface: (surface) => {
        if (surfaceRef !== undefined) surfaceRef.current = surface
      },
    })
    session.current = started
    return () => {
      session.current = null
      started.destroy()
    }
    // `t`: the editor's label follows the language, so a switch rebuilds it.
  }, [synced, ydoc, writable, vimKeys, queryClient, docId, t, surfaceRef])

  return (
    <div className="space-y-1">
      <p aria-live="polite" className="text-fg-muted text-xs" data-source-state={state}>
        {state === "saved"
          ? t`Markdown saved`
          : state === "pending"
            ? t`Saving…`
            : state === "waiting"
              ? t`Waiting for a co-editor to pause in this block…`
              : state === "snapshot"
                ? t`Saving a version before the first change…`
                : state === "snapshot-failed"
                  ? t`A version could not be saved first, so your changes are not saved yet. They are kept; retrying…`
                  : t`This Markdown cannot be saved yet. Fix it to save your changes.`}
      </p>
      {state === "snapshot-failed" && (
        <UnsavedSourceActions
          text={() => session.current?.draftText() ?? ""}
          onRetry={() => session.current?.retry()}
          onDiscard={() => session.current?.discard()}
        />
      )}
      <div
        ref={host}
        data-testid="source-editor"
        className="border-line mx-auto min-h-[60vh] max-w-[80ch] rounded-md border px-3"
      />
    </div>
  )
}
