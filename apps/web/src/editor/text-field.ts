/**
 * An editor as a text field components may write into (`TextField` of the component SDK): its
 * selection and text read as Markdown, and Markdown given back at the cursor or over a range, as
 * one step of the editor's own undo, with Undo offered in a notice too. A field made for an action
 * keeps the range the action was offered on; the field the panel writes into follows the cursor.
 */
import type { OpenItem, TextField } from "@audit/component-sdk/web"
import { childrenOf, isJsonNode } from "@audit/editor/json"
import { jsonToMarkdown, markdownToJson } from "@audit/editor/markdown"
import { toast } from "@audit/web-core/toast"
import { t } from "@lingui/core/macro"
import type { Content, Editor } from "@tiptap/core"

const markdownOf = (content: unknown): string =>
  isJsonNode(content) ? jsonToMarkdown(content).trim() : ""

/** The blocks Markdown makes; one paragraph is put inline, so a sentence stays in its line. */
const contentOf = (markdown: string): Content => {
  const blocks = childrenOf(markdownToJson(markdown))
  const only = blocks.length === 1 ? blocks[0] : undefined
  // The reader's JSON is the editor's own schema: TipTap takes it as content.
  const content = only?.type === "paragraph" ? childrenOf(only) : blocks
  return content as Content
}

export const editorTextField = (
  editor: Editor,
  where: TextField["in"],
  item: OpenItem | null,
  /** The range an action was offered on; without one, the cursor's at each call. */
  fixed?: { readonly from: number; readonly to: number },
): TextField => {
  const range = () => fixed ?? { from: editor.state.selection.from, to: editor.state.selection.to }
  const usable = () => !editor.isDestroyed && editor.isEditable
  const within = (at: { readonly from: number; readonly to: number }) =>
    at.from >= 0 && at.to <= editor.state.doc.content.size && at.from <= at.to
  const apply = (
    at: { readonly from: number; readonly to: number },
    markdown: string,
    said: string,
  ) => {
    if (!usable() || !within(at)) return false
    const done = editor.chain().focus().insertContentAt(at, contentOf(markdown)).run()
    if (done)
      toast({
        title: said,
        action: { label: t`Undo`, onClick: () => void editor.chain().focus().undo().run() },
      })
    return done
  }
  return {
    in: where,
    item,
    selection: () => {
      if (editor.isDestroyed) return ""
      const at = range()
      if (at.from === at.to) return ""
      return markdownOf({
        type: "doc",
        content: editor.state.doc.slice(at.from, at.to).content.toJSON() ?? [],
      })
    },
    text: () => (editor.isDestroyed ? "" : markdownOf(editor.getJSON())),
    insert: (markdown) => {
      const at = range()
      return apply({ from: at.to, to: at.to }, markdown, t`Text inserted`)
    },
    replace: (markdown) => {
      const at = range()
      const whole = { from: 0, to: editor.state.doc.content.size }
      return apply(at.from === at.to ? whole : at, markdown, t`Text replaced`)
    },
  }
}
