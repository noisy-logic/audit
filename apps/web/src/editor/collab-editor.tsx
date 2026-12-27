/**
 * A live document: the editor bound to a Yjs document and its Hocuspocus connection, with shared
 * history (each pane undoes only its own typing), co-editors' carets and component blocks. The doc
 * screen owns the connection (`web-core/docs/live-docs`); this only edits. It stays read-only until
 * the document has synced: edits made before carry only this tab's Yjs id, which the server
 * refuses.
 */
import { awarenessUsers } from "@audit/web-core/docs/doc-editor"
import { collabExtensions, type CollabUser } from "@audit/web-core/editor/collab-extensions"
import { CommentHighlight, type AnchorRange } from "@audit/web-core/editor/comments-anchor"
import type { AnyExtension, Editor } from "@tiptap/core"
import { createSignal, onCleanup, untrack, type JSX } from "solid-js"
import { EditorSurface, type CollabSource, type EditorContext } from "./editor-surface.tsx"

export interface CollabEditorProps extends EditorContext {
  readonly source: CollabSource
  readonly label: string
  /** The reader may write now (their role, reading mode); the editor also waits for the sync. */
  readonly editable: boolean
  readonly placeholder?: string
  /** Where this reader's folds of this doc are kept. */
  readonly foldKey?: string | null
  readonly extensions?: ReadonlyArray<AnyExtension>
  /** Open comments on a selection, highlighted in the text; read again on each change. */
  readonly commentAnchors?: () => ReadonlyArray<AnchorRange>
  readonly keys?: Readonly<Record<string, (editor: Editor) => boolean>>
  readonly autofocus?: boolean | "end"
  readonly class?: string
  readonly header?: JSX.Element
  readonly onReady?: (editor: Editor) => void
  readonly onChange?: (editor: Editor) => void
  /** The co-editors present, whenever that changes. */
  readonly onPresence?: (users: ReadonlyArray<CollabUser>) => void
}

export const CollabEditor = (props: CollabEditorProps) => {
  const source = untrack(() => props.source)
  const [synced, setSynced] = createSignal(source.provider.isSynced)
  const markSynced = () => setSynced(true)
  source.provider.on("synced", markSynced)
  onCleanup(() => source.provider.off("synced", markSynced))

  const awareness = source.provider.awareness
  if (awareness !== null) {
    const publish = () => props.onPresence?.(awarenessUsers(awareness.getStates()))
    publish()
    awareness.on("change", publish)
    onCleanup(() => awareness.off("change", publish))
  }

  return (
    <EditorSurface
      {...props}
      variant="collab"
      collabSchema={(base) => collabExtensions(base, source.ydoc, source.provider, source.user)}
      extensions={[
        ...(props.extensions ?? []),
        ...(props.commentAnchors === undefined
          ? []
          : [CommentHighlight.configure({ getAnchors: props.commentAnchors })]),
      ]}
      tags
      editable={props.editable && synced()}
    />
  )
}
