/**
 * Source mode: the doc's Markdown in CodeMirror 6, kept in step with the shared Yjs document by
 * `SourceSync`. The interface gives it an element and shows its state; loaded on first use, so
 * CodeMirror stays out of the app shell.
 */
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands"
import { markdown, markdownLanguage } from "@codemirror/lang-markdown"
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language"
import { Annotation, EditorState, type Extension, Transaction } from "@codemirror/state"
import { EditorView, keymap } from "@codemirror/view"
import { tags } from "@lezer/highlight"
import { t } from "@lingui/core/macro"
import type { QueryClient } from "@tanstack/query-core"
import type * as Y from "yjs"
import type { DocId } from "@audit/domain/ids"
import { SourceSync, type SourceSyncState } from "@audit/editor/source-sync"
import { ydocNode } from "@audit/editor/source"
import { ydocToJson } from "@audit/editor/ydoc"
import { docStats, type TextStats } from "../stats.ts"
import { setUnsavedSource, unsavedSourceOf } from "../tabs.ts"
import type { TextSurface } from "../text-surface.ts"
import { sourceExtensions } from "./extensions.ts"
import { takeSourceSnapshot } from "./snapshot.ts"
import { sourceSurface } from "./surface.ts"

export type { SourceSyncState }

/**
 * The Markdown's colours in the app's tokens, so they hold 4.5:1 in both themes, as the code
 * blocks of the rich text do. Headings are bold, never underlined: CodeMirror's default style
 * underlines them, which reads as a link.
 */
const sourceHighlight = HighlightStyle.define([
  { tag: tags.heading, fontWeight: "600", color: "var(--color-fg-strong)" },
  { tag: tags.strong, fontWeight: "600" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strikethrough, textDecoration: "line-through" },
  { tag: [tags.link, tags.url], color: "var(--color-link)" },
  {
    tag: [tags.processingInstruction, tags.meta, tags.comment, tags.quote, tags.contentSeparator],
    color: "var(--color-fg-subtle)",
  },
  {
    tag: [tags.keyword, tags.modifier, tags.controlKeyword, tags.operatorKeyword],
    color: "var(--color-accent)",
  },
  { tag: [tags.string, tags.regexp, tags.inserted], color: "var(--color-success)" },
  { tag: [tags.number, tags.bool, tags.atom, tags.literal], color: "var(--color-warning)" },
  { tag: [tags.typeName, tags.className, tags.namespace], color: "var(--color-info)" },
  { tag: [tags.tagName, tags.deleted, tags.invalid], color: "var(--color-danger)" },
])

/** Marks the view changes that came from the document rather than from the person. */
const fromDoc = Annotation.define<true>()

export interface SourceSessionOptions {
  /** Where the editor goes. */
  readonly parent: HTMLElement
  readonly docId: DocId
  /** The shared document, once its connection finished the first sync. */
  readonly ydoc: Y.Doc
  readonly writable: boolean
  readonly vimKeys: boolean
  readonly queryClient: QueryClient
  /** The doc's title now, read by the `[[` completion when it runs: a rename keeps the editor. */
  readonly docTitle: () => string
  readonly onState: (state: SourceSyncState) => void
  /** The editor as the header's surface (Copy as Markdown, components' text actions); `null` once it is gone. */
  readonly onSurface?: (surface: TextSurface | null) => void
  /** The doc's words and characters, as the editor counts them, again after each change. */
  readonly onStats?: (stats: TextStats) => void
}

export interface SourceSession {
  /** The text that could not be saved yet, for Copy. */
  readonly draftText: () => string
  readonly retry: () => void
  /** Drops the edits that could not be saved, and their kept copy. */
  readonly discard: () => void
  /** Writes what is left before the editor goes; what cannot be written is kept. */
  readonly destroy: () => void
}

/**
 * Opens source mode in `parent`. Edits kept from an earlier session (a failed version, a reload)
 * come back; edits that cannot be saved are kept outside the editor until written or discarded.
 */
export const startSourceSession = (options: SourceSessionOptions): SourceSession => {
  const { parent, docId, ydoc, writable, queryClient, onState, onSurface, onStats } = options
  let view: EditorView | null = null
  let sync: SourceSync | null = null
  let destroyed = false
  // Counted from the shared document, not the Markdown, so the marks and block ids are not words.
  let statsTimer: ReturnType<typeof setTimeout> | undefined
  const countLater = () => {
    clearTimeout(statsTimer)
    statsTimer = setTimeout(() => onStats?.(docStats(ydocNode(ydoc))), 200)
  }
  if (onStats !== undefined) {
    onStats(docStats(ydocNode(ydoc)))
    ydoc.on("update", countLater)
  }

  const start = (vim: Extension) => {
    if (destroyed) return
    const live = new SourceSync({
      ydoc,
      view: {
        text: () => view?.state.doc.toString() ?? "",
        applyRemote: (changes) =>
          view?.dispatch({
            changes,
            annotations: [fromDoc.of(true), Transaction.addToHistory.of(false)],
          }),
      },
      restore: writable ? (unsavedSourceOf(docId) ?? undefined) : undefined,
      onUnsaved: (draft) => setUnsavedSource(docId, draft),
      onState: (next) => {
        onState(next)
        // Kept outside the editor while they cannot be saved; cleared once written or discarded.
        if (next === "saved") setUnsavedSource(docId, null)
        else if ((next === "snapshot-failed" || next === "invalid") && sync !== null) {
          setUnsavedSource(docId, sync.draft())
        }
      },
      // Risk 1 of the spec: a version of the doc is kept before this session's first source
      // edit lands, whichever way source mode was entered (the toggle, a restored tab).
      beforeFirstWrite: () => takeSourceSnapshot(docId),
    })
    sync = live
    if (live.dirty) onState("pending")
    // Kept edits the doc already holds (written by an earlier session's background save).
    else if (writable) setUnsavedSource(docId, null)
    view = new EditorView({
      parent,
      state: EditorState.create({
        doc: live.text,
        extensions: [
          vim,
          history(),
          keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
          markdown({ base: markdownLanguage }),
          syntaxHighlighting(sourceHighlight),
          sourceExtensions({
            queryClient,
            docId,
            docTitle: options.docTitle,
            // The doc as the text has it (unsaved headings included), for `[[#` completion.
            currentDoc: () => (view === null ? ydocToJson(ydoc) : sourceSurface(view, ydoc).doc()),
          }),
          EditorState.readOnly.of(!writable),
          EditorView.editable.of(writable),
          EditorView.contentAttributes.of({
            "aria-label": t`Document Markdown`,
            "aria-multiline": "true",
          }),
          EditorView.updateListener.of((update) => {
            for (const tr of update.transactions) {
              if (tr.docChanged && tr.annotation(fromDoc) !== true) live.local(tr.changes)
            }
          }),
        ],
      }),
    })
    onSurface?.(sourceSurface(view, ydoc))
  }

  if (options.vimKeys) void import("@replit/codemirror-vim").then(({ vim }) => start(vim()))
  else start([])

  return {
    draftText: () => sync?.draft().text ?? "",
    retry: () => {
      sync?.retry()
    },
    discard: () => {
      sync?.discard()
      setUnsavedSource(docId, null)
    },
    destroy: () => {
      destroyed = true
      clearTimeout(statsTimer)
      ydoc.off("update", countLater)
      onSurface?.(null)
      sync?.destroy()
      view?.destroy()
      sync = null
    },
  }
}
