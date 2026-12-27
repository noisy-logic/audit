import type { Editor, JSONContent, Range } from "@tiptap/core"

/**
 * Puts a block node (an embed, an image, a file, a task card) in place of `range`, followed by an
 * empty paragraph holding the caret. Left selected, the block would be replaced by the next key.
 */
export const insertBlock = (editor: Editor, range: Range, node: JSONContent): boolean =>
  editor
    .chain()
    .focus()
    .deleteRange(range)
    .insertContent([node, { type: "paragraph" }])
    .run()
