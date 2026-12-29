import { Extension } from "@tiptap/core"
import { Plugin } from "@tiptap/pm/state"
import { Decoration, DecorationSet } from "@tiptap/pm/view"

/**
 * Marks the top-level block that holds the caret, in the same update that puts it there. A doc's
 * blocks out of view are not drawn (`content-visibility` in `rich-text.css`), and one just made
 * counts as out of view until the next frame: a letter typed into it right after Enter was read
 * with the caret still before it, and the rest of the text went in front of that letter.
 */
export const CaretBlock = Extension.create({
  name: "caretBlock",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          decorations: ({ doc, selection: { $head } }) =>
            $head.depth === 0
              ? null
              : DecorationSet.create(doc, [
                  Decoration.node($head.before(1), $head.after(1), { "data-caret-block": "" }),
                ]),
        },
      }),
    ]
  },
})
