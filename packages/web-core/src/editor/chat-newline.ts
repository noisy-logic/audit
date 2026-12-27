import { Extension } from "@tiptap/core"

/**
 * Enter sends, so Shift+Enter is the newline: a new line in a code block, a new item in a list,
 * and a line break anywhere else. Runs before the hard-break shortcut.
 */
export const ChatNewline = Extension.create({
  name: "chatNewline",
  priority: 1000,
  addKeyboardShortcuts() {
    return {
      "Shift-Enter": ({ editor }) =>
        editor.commands.first(({ commands }) => [
          () => commands.newlineInCode(),
          () => commands.splitListItem("listItem"),
          () => commands.splitListItem("taskItem"),
        ]),
    }
  },
})
