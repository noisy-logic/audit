/**
 * A doc's text: the collaborative editor for people who may write (read-only in reading mode) or
 * comment (a comment's anchor is written through the editor's Yjs binding), the read-only renderer
 * for people who may only read. The renderer draws every node as the editor does (`RichTextView`),
 * open comments' highlights included, from the same live Yjs text, so someone who only reads never
 * downloads TipTap. What it does not draw: a block an installed component draws (such a doc is read
 * in the editor) and folded sections. Writers keep those in reading mode, as Obsidian's reading
 * view does; they have the editor already, so the renderer would save them nothing.
 *
 * Until the live text has synced, both draw the doc's saved text (`docTextQuery`) read-only in the
 * same place, without a caret and without the focus: nothing typed there could be kept. Playing
 * keys back could not be made certain (a dead key or an IME composes only in an editable element,
 * and Backspace, arrows, paste or undo would act on a text that may have changed since it was
 * saved). The editor starts once the browser is idle, or when that text is first pressed, and
 * takes over when it holds the live text, with the caret where the person pressed. An empty note
 * starts its editor at once: whoever opens one comes to type in it.
 */
import { SkeletonText } from "@audit/kit/skeleton"
import { childrenOf, isJsonNode } from "@audit/editor/json"
import type { HocuspocusProvider } from "@hocuspocus/provider"
import type { DocId } from "@audit/domain/ids"
import {
  fragmentJson,
  needsEditorToRead,
  TEXT_FIELD,
  type TextAnchor,
} from "@audit/web-core/docs/reading"
import type { CollabUser } from "@audit/web-core/editor/collab-extensions"
import { readFolds } from "@audit/web-core/editor/folds"
import { holdTyping } from "@audit/web-core/shortcuts/keys"
import { knownComponents } from "@audit/web-core/extensions/known"
import { t } from "@lingui/core/macro"
import { docTextQuery } from "@audit/web-core/docs/queries"
import type { Editor } from "@tiptap/core"
import { useQuery } from "@tanstack/solid-query"
import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  Show,
  Suspense,
  untrack,
  type Accessor,
} from "solid-js"
import type * as Y from "yjs"
import {
  CollabEditor,
  preloadCollabEditor,
  RichTextView,
  type CollabEditorProps,
} from "../editor/index.ts"
import { createIdleStart } from "../lib/reactive.ts"
import { keepPlaceIn, pointIn, textBlocks } from "./hold-place.ts"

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

/** The doc's saved text, read-only, for someone who only reads, until its live copy is drawn. */
const SavedText = (props: { text: unknown; ref: (element: HTMLElement) => void }) => (
  <div data-doc-saved="" role="document" ref={props.ref}>
    <RichTextView doc={props.text} />
  </div>
)

/** The live text drawn read-only, redrawn a moment after others' edits. */
const DocReader = (props: {
  saved: Accessor<unknown>
  ydoc: Y.Doc
  synced: Accessor<boolean>
  anchors: Accessor<ReadonlyArray<TextAnchor>>
  onSurface: (element: HTMLElement | undefined) => void
  onChange: () => void
}) => {
  const fragment = props.ydoc.getXmlFragment(TEXT_FIELD)
  let savedElement: HTMLElement | undefined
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
    <Show
      when={props.synced() || fragment.length > 0}
      fallback={
        <Show when={props.saved()} fallback={<SkeletonText lines={6} />}>
          {(text) => <SavedText text={text()} ref={(element) => (savedElement = element)} />}
        </Show>
      }
    >
      <div
        data-doc-reader=""
        ref={(element) => {
          // Drawn in the saved text's place, which is still there.
          const keep = savedElement?.isConnected === true ? keepPlaceIn(savedElement) : undefined
          savedElement = undefined
          if (keep !== undefined) queueMicrotask(() => keep(element))
          requestAnimationFrame(() =>
            props.onSurface(element.querySelector<HTMLElement>(".rich-text") ?? element),
          )
        }}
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
  // A doc whose live copy this tab still holds draws it at once; others draw the saved text first.
  const liveAtStart = untrack(props.synced) || props.ydoc.getXmlFragment(TEXT_FIELD).length > 0
  const savedQuery = useQuery(() => ({ ...docTextQuery(props.docId), enabled: !liveAtStart }))
  const saved = () => (liveAtStart ? undefined : savedQuery.data)
  return (
    <Show
      when={inEditor()}
      fallback={
        <DocReader
          saved={saved}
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
        const [started, wake] = createIdleStart()
        // Its code comes with the page's, to be there when the page is idle.
        preloadCollabEditor()
        const [editor, setEditor] = createSignal<Editor>()
        const [tookOver, setTookOver] = createSignal(liveAtStart)
        // Folded sections and components' blocks would draw otherwise in the editor: the text would
        // move under the caret when it takes over.
        const folded = Object.values(readFolds(props.foldKey)).includes(true)
        const drawSaved = () => {
          const text = saved()
          return (
            !tookOver() &&
            !folded &&
            isJsonNode(text) &&
            // Not empty paragraphs only, as a new note's text is.
            !childrenOf(text).every(
              (node) => node.type === "paragraph" && childrenOf(node).length === 0,
            ) &&
            !needsEditorToRead(text, knownComponents())
          )
        }
        // Without saved text to draw (a failed read, folds, an empty note), the editor starts at
        // once. Once started, it stays.
        const mounted = createMemo(
          (was: boolean) =>
            was ||
            started() ||
            savedQuery.isError ||
            (savedQuery.data !== undefined && !drawSaved()),
          liveAtStart || folded,
        )
        let savedElement: HTMLElement | undefined
        // Where the person pressed on the saved text, until they press elsewhere.
        let point: ReturnType<typeof pointIn>
        // Letters typed after that press were meant for the text: they run none of the page's
        // shortcuts on the doc's scroller (`g h` would leave the page).
        let release: (() => void) | undefined
        const pressAway = (event: PointerEvent) => {
          if (event.target instanceof Node && savedElement?.contains(event.target) === true) return
          releaseKeys()
        }
        const releaseKeys = () => {
          point = undefined
          release?.()
          release = undefined
          document.removeEventListener("pointerdown", pressAway, true)
        }
        onCleanup(releaseKeys)
        const announce = (ready: Editor) => {
          props.onEditor(ready)
          props.onSurface(ready.view.dom)
          props.onChange()
        }
        createEffect(() => {
          const ready = editor()
          if (ready === undefined || tookOver() || !props.synced()) return
          // The saved text goes with the swap. A press on it, with the focus not taken elsewhere
          // since (it rests on the page or the doc's scroller), puts the caret where it was.
          const holder = document.activeElement
          const pressed =
            holder === null ||
            holder === document.body ||
            (savedElement !== undefined && holder.contains(savedElement))
          const keep = savedElement === undefined ? undefined : keepPlaceIn(savedElement)
          // A link of the saved text read from the keyboard: the same link in the editor (by its
          // place among the links) takes the focus, else the editor; never the page.
          const link =
            holder instanceof HTMLElement &&
            holder !== savedElement &&
            savedElement?.contains(holder)
              ? [...savedElement.querySelectorAll("a[href]")].indexOf(holder)
              : undefined
          setTookOver(true)
          announce(ready)
          if (keep !== undefined) queueMicrotask(() => ready.isDestroyed || keep(ready.view.dom))
          if (link !== undefined)
            queueMicrotask(() => {
              if (ready.isDestroyed || (document.activeElement ?? document.body) !== document.body)
                return
              const same = ready.view.dom.querySelectorAll<HTMLElement>("a[href]")[link]
              same?.focus({ preventScroll: true })
              if (same !== undefined && document.activeElement === same) return
              // An editable text's links take no focus of their own: the caret goes to the link.
              ready.view.dom.focus({ preventScroll: true })
              if (same !== undefined) ready.commands.setTextSelection(ready.view.posAtDOM(same, 0))
            })
          if (!pressed || !props.canWrite || props.reading) {
            releaseKeys()
            return
          }
          // The editor becomes writable in the same update or a few frames after it shows.
          const place = () => {
            if (ready.isDestroyed || point === undefined || document.activeElement !== holder) {
              releaseKeys()
              return
            }
            if (!ready.isEditable) {
              requestAnimationFrame(place)
              return
            }
            const box = textBlocks(ready.view.dom)[point.block]?.getBoundingClientRect()
            const position =
              box === undefined
                ? null
                : ready.view.posAtCoords({ left: box.left + point.x, top: box.top + point.y })
            // At once: TipTap's own focus waits a frame, and keys typed until then go nowhere.
            ready.view.focus()
            if (position !== null) ready.commands.setTextSelection(position.pos)
            releaseKeys()
          }
          queueMicrotask(place)
        })
        return (
          <>
            <Show when={drawSaved()}>
              <div
                ref={(element) => {
                  savedElement = element
                  // The outline reads the saved text's headings until the editor takes over.
                  requestAnimationFrame(() => {
                    if (!tookOver())
                      props.onSurface(element.querySelector<HTMLElement>(".rich-text") ?? element)
                  })
                }}
                data-doc-saved=""
                onPointerDown={(event) => {
                  if (savedElement === undefined) return
                  point = pointIn(savedElement, event.clientX, event.clientY)
                  release ??= holdTyping()
                  document.addEventListener("pointerdown", pressAway, true)
                  wake()
                }}
              >
                <RichTextView doc={saved()} />
              </div>
            </Show>
            <Show when={mounted()}>
              <div class={drawSaved() ? "hidden" : undefined}>
                <Suspense fallback={drawSaved() ? undefined : <SkeletonText lines={6} />}>
                  <CollabEditor
                    source={{ ydoc: props.ydoc, provider: props.provider, user: props.user }}
                    label={t`Doc text`}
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
                      // Ready before any saved text was drawn: it shows at once, as it did before.
                      if (!drawSaved()) setTookOver(true)
                      if (tookOver()) announce(ready)
                      else setEditor(ready)
                    }}
                    onChange={() => props.onChange()}
                    onPresence={props.onPresence}
                    commentAnchors={props.anchors}
                    keys={{ "Mod-Alt-m": props.onCommentKey }}
                  />
                </Suspense>
              </div>
            </Show>
            <Show when={!mounted() && !drawSaved()}>
              <SkeletonText lines={6} />
            </Show>
          </>
        )
      }}
    </Show>
  )
}
