/**
 * A doc's text: the collaborative editor for people who may write (read-only in reading mode) or
 * comment (a comment's anchor is written through the editor's Yjs binding), the read-only renderer
 * for people who may only read. The renderer draws every node as the editor does (`RichTextView`),
 * open comments' highlights included, from the same live Yjs text, so someone who only reads never
 * downloads TipTap. What it does not draw: a block an installed component draws (such a doc is read
 * in the editor) and folded sections. Writers keep those in reading mode, as Obsidian's reading
 * view does; they have the editor already, so the renderer would save them nothing.
 */
import { SkeletonText } from "@audit/kit/skeleton"
import type { HocuspocusProvider } from "@hocuspocus/provider"
import type { DocId } from "@audit/domain/ids"
import {
  fragmentJson,
  needsEditorToRead,
  TEXT_FIELD,
  type TextAnchor,
} from "@audit/web-core/docs/reading"
import type { CollabUser } from "@audit/web-core/editor/collab-extensions"
import { knownComponents } from "@audit/web-core/extensions/known"
import { t } from "@lingui/core/macro"
import type { Editor } from "@tiptap/core"
import { createMemo, createSignal, onCleanup, Show, Suspense, type Accessor } from "solid-js"
import type * as Y from "yjs"
import { CollabEditor, RichTextView, type CollabEditorProps } from "../editor/index.ts"

export interface DocTextProps {
  readonly docId: DocId
  readonly title: string
  readonly ydoc: Y.Doc
  readonly provider: HocuspocusProvider
  readonly user: CollabUser
  readonly synced: Accessor<boolean>
  readonly canWrite: boolean
  readonly canComment: boolean
  readonly reading: boolean
  readonly project: { readonly id: string; readonly slug: string } | null
  readonly foldKey: string
  readonly upload: CollabEditorProps["upload"]
  readonly createDoc: CollabEditorProps["createDoc"]
  readonly onEditor: (editor: Editor | undefined) => void
  /** The element holding the text's blocks, for the outline and the links out. */
  readonly onSurface: (element: HTMLElement | undefined) => void
  readonly onChange: () => void
  readonly onPresence: (people: ReadonlyArray<CollabUser>) => void
  /** Open comments on a selection, highlighted in the text. */
  readonly anchors: Accessor<ReadonlyArray<TextAnchor>>
  /** Ctrl/⌘ Alt M in the editor: comment on the selection. */
  readonly onCommentKey: (editor: Editor) => boolean
}

/** The live text drawn read-only, redrawn a moment after others' edits. */
const DocReader = (props: {
  ydoc: Y.Doc
  synced: Accessor<boolean>
  anchors: Accessor<ReadonlyArray<TextAnchor>>
  onSurface: (element: HTMLElement | undefined) => void
  onChange: () => void
}) => {
  const fragment = props.ydoc.getXmlFragment(TEXT_FIELD)
  // Bumped a moment after a change to the text, so a burst of edits redraws once.
  const [version, setVersion] = createSignal(0)
  const json = createMemo(() => {
    version()
    return fragmentJson(fragment, props.anchors())
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  const changed = () => {
    timer ??= setTimeout(() => {
      timer = undefined
      setVersion((current) => current + 1)
      props.onChange()
    }, 150)
  }
  fragment.observeDeep(changed)
  onCleanup(() => {
    fragment.unobserveDeep(changed)
    clearTimeout(timer)
    props.onSurface(undefined)
  })
  return (
    <Show when={props.synced() || fragment.length > 0} fallback={<SkeletonText lines={6} />}>
      <div
        data-doc-reader=""
        ref={(element) =>
          requestAnimationFrame(() =>
            props.onSurface(element.querySelector<HTMLElement>(".rich-text") ?? element),
          )
        }
      >
        <RichTextView doc={json()} linkCards />
      </div>
    </Show>
  )
}

export const DocText = (props: DocTextProps) => {
  // Read in the editor only when the text holds a block the renderer cannot draw.
  const readsInEditor = () =>
    props.synced() &&
    needsEditorToRead(fragmentJson(props.ydoc.getXmlFragment(TEXT_FIELD)), knownComponents())
  const inEditor = () => props.canWrite || props.canComment || readsInEditor()
  return (
    <Show
      when={inEditor()}
      fallback={
        <DocReader
          ydoc={props.ydoc}
          synced={props.synced}
          anchors={props.anchors}
          onSurface={props.onSurface}
          onChange={props.onChange}
        />
      }
    >
      {(_inEditor) => {
        // Leaving the editor (to read) leaves nothing pointing at it.
        onCleanup(() => {
          props.onEditor(undefined)
          props.onSurface(undefined)
        })
        return (
          <Suspense fallback={<SkeletonText lines={6} />}>
            <CollabEditor
              source={{ ydoc: props.ydoc, provider: props.provider, user: props.user }}
              label={t`Document content`}
              editable={props.canWrite && !props.reading}
              docId={props.docId}
              docTitle={props.title}
              project={props.project}
              canResolve={props.canWrite}
              upload={props.upload}
              createDoc={props.createDoc}
              foldKey={props.foldKey}
              placeholder={t`Start writing, or type / for commands`}
              onReady={(ready) => {
                props.onEditor(ready)
                props.onSurface(ready.view.dom)
                props.onChange()
              }}
              onChange={() => props.onChange()}
              onPresence={props.onPresence}
              commentAnchors={props.anchors}
              keys={{ "Mod-Alt-m": props.onCommentKey }}
            />
          </Suspense>
        )
      }}
    </Show>
  )
}
