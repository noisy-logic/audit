/**
 * Markdown read from and written into a span of an editor, as one step of its undo: what a text
 * field (`text-field.ts`) and an offered text (`text-offer.tsx`) both write with.
 */
import { childrenOf, isJsonNode } from "@audit/editor/json"
import { jsonToMarkdown, markdownToJson } from "@audit/editor/markdown"
import { toast } from "@audit/web-core/toast"
import { t } from "@lingui/core/macro"
import type { Content, Editor } from "@tiptap/core"
import { TextSelection } from "@tiptap/pm/state"

export interface Span {
  readonly from: number
  readonly to: number
}

export const markdownOf = (content: unknown): string =>
  isJsonNode(content) ? jsonToMarkdown(content).trim() : ""

/**
 * The blocks Markdown makes; one paragraph is put inline unless `block`, so a sentence stays in
 * its line.
 */
const contentOf = (markdown: string, block = false): Content => {
  const blocks = childrenOf(markdownToJson(markdown))
  const only = blocks.length === 1 ? blocks[0] : undefined
  // The reader's JSON is the editor's own schema: TipTap takes it as content.
  const content = !block && only?.type === "paragraph" ? childrenOf(only) : blocks
  return content as Content
}

/** The selection's (or a span's) Markdown. */
export const markdownBetween = (editor: Editor, at: Span): string =>
  at.from === at.to
    ? ""
    : markdownOf({
        type: "doc",
        content: editor.state.doc.slice(at.from, at.to).content.toJSON() ?? [],
      })

/**
 * Writes Markdown over `at` (inserts it where `at` is empty) as one step of the editor's undo,
 * selects what it wrote and offers Undo; `block` writes whole blocks. `false` when the field is
 * gone, read-only or `at` is no longer in it.
 */
export const writeMarkdown = (
  editor: Editor,
  at: Span,
  markdown: string,
  options: { readonly said: string; readonly block?: boolean },
): boolean => {
  if (editor.isDestroyed || !editor.isEditable) return false
  if (at.from < 0 || at.to > editor.state.doc.content.size || at.from > at.to) return false
  const done = editor
    .chain()
    .focus()
    .insertContentAt(at, contentOf(markdown, options.block))
    .command(({ tr }) => {
      // What was written stays selected, so the person sees it and may act on it again.
      const from = tr.mapping.map(at.from, -1)
      const to = tr.mapping.map(at.to, 1)
      if (to > from) tr.setSelection(TextSelection.create(tr.doc, from, to))
      return true
    })
    .run()
  if (done)
    toast({
      title: options.said,
      action: { label: t`Undo`, onClick: () => void editor.chain().focus().undo().run() },
    })
  return done
}
