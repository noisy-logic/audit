/**
 * An editor as a text field components may write into (`TextField` of the component SDK): its
 * selection and text read as Markdown, and Markdown given back at the cursor or over a range, as
 * one step of the editor's own undo, with Undo offered in a notice too. A field made for an action
 * keeps the range the action was offered on; the field the panel writes into follows the cursor.
 * Text a component offers is shown under the range first (`text-offer.tsx`).
 */
import type { OpenItem, TextField } from "@audit/component-sdk/web"
import { t } from "@lingui/core/macro"
import type { Editor } from "@tiptap/core"
import { showOffer } from "./text-offer.tsx"
import { markdownBetween, markdownOf, type Span, writeMarkdown } from "./text-span.ts"

export const editorTextField = (
  editor: Editor,
  where: TextField["in"],
  item: OpenItem | null,
  /** The range an action was offered on; without one, the cursor's at each call. */
  fixed?: Span,
): TextField => {
  const range = () => fixed ?? { from: editor.state.selection.from, to: editor.state.selection.to }
  return {
    in: where,
    item,
    selection: () => (editor.isDestroyed ? "" : markdownBetween(editor, range())),
    text: () => (editor.isDestroyed ? "" : markdownOf(editor.getJSON())),
    insert: (markdown) => {
      const at = range()
      return writeMarkdown(editor, { from: at.to, to: at.to }, markdown, {
        said: t`Text inserted`,
      })
    },
    replace: (markdown) => {
      const at = range()
      const whole = { from: 0, to: editor.state.doc.content.size }
      return writeMarkdown(editor, at.from === at.to ? whole : at, markdown, {
        said: t`Text replaced`,
      })
    },
    offer: (offer) => !editor.isDestroyed && showOffer(editor, range(), offer),
  }
}
