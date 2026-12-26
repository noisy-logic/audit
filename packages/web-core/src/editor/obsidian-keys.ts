import { Extension, type Editor } from "@tiptap/core"
import type { ResolvedPos } from "@tiptap/pm/model"
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state"
import { focusEnd } from "./focus-editor.ts"

/** The depth of the block a line move acts on: the list item holding the caret, else the top block. */
const movableDepth = ($pos: ResolvedPos): number => {
  for (let depth = $pos.depth; depth > 0; depth--) {
    const name = $pos.node(depth).type.name
    if (name === "listItem" || name === "taskItem") return depth
  }
  return Math.min(1, $pos.depth)
}

/**
 * Moves the block holding the caret (a list item with what is nested under it, or a top-level
 * block) one place up or down among its siblings, keeping the caret in it. As Obsidian's
 * Alt+↑/↓ ("Move line up/down").
 */
export const moveBlock = (editor: Editor, step: -1 | 1): boolean =>
  editor.commands.command(({ tr, dispatch }) => {
    const { $from } = tr.selection
    const depth = movableDepth($from)
    if (depth < 1) return false
    const parent = $from.node(depth - 1)
    const index = $from.index(depth - 1)
    const target = index + step
    if (target < 0 || target >= parent.childCount) return false
    const start = $from.before(depth)
    const end = $from.after(depth)
    if (dispatch === undefined) return true
    // The neighbour moves across, so the caret (and a collaborator's) stays where it is in the text.
    const sibling = parent.child(target)
    if (step === -1) {
      tr.insert(end, sibling)
      tr.delete(start - sibling.nodeSize, start)
    } else {
      tr.delete(end, end + sibling.nodeSize)
      tr.insert(start, sibling)
    }
    tr.scrollIntoView()
    return true
  })

/** Toggles the checkbox of the task item holding the caret, or turns the line into a task. */
export const toggleCheckbox = (editor: Editor): boolean => {
  const { $from } = editor.state.selection
  for (let depth = $from.depth; depth > 0; depth--) {
    const node = $from.node(depth)
    if (node.type.name !== "taskItem") continue
    const pos = $from.before(depth)
    return editor.commands.command(({ tr }) => {
      tr.setNodeMarkup(pos, undefined, { ...node.attrs, checked: node.attrs.checked !== true })
      return true
    })
  }
  return editor.commands.toggleTaskList()
}

/** Typed with a selection, these wrap it in their mark instead of replacing it. */
const MARK_KEYS: Readonly<Record<string, string>> = {
  "*": "italic",
  _: "italic",
  "=": "highlight",
  "~": "strike",
  "`": "code",
}

/** Typed with a selection, these wrap it in the pair instead of replacing it. */
const PAIRS: Readonly<Record<string, string>> = {
  "(": ")",
  "[": "]",
  "{": "}",
  '"': '"',
}

/** Brackets typed with no selection close themselves, as in Obsidian. */
const AUTO_PAIRS: Readonly<Record<string, string>> = { "(": ")", "[": "]", "{": "}" }
const CLOSERS = new Set([")", "]", "}"])

interface PairMeta {
  readonly add?: number
  readonly remove?: number
}

/** Where closers this plugin paired sit, so typing one there steps over it. */
const pairKey = new PluginKey<ReadonlyArray<number>>("obsidianPairs")

/**
 * Obsidian's editing keys that the editor does not have yet: Alt+↑/↓ move the line or list item,
 * Ctrl/⌘+L toggles a checkbox, Ctrl/⌘+] and Ctrl/⌘+[ indent and unindent list items, and typing a
 * Markdown mark or an opening bracket over a selection wraps it instead of replacing it, brackets
 * typed with no selection close themselves, and Ctrl/⌘+K starts a Markdown link.
 * Tab and Shift+Tab already indent list items, and Enter continues a list.
 */
export const ObsidianKeys = Extension.create({
  name: "obsidianKeys",
  // Its text input runs before the input rules, so a paired closer can hand the typed one on.
  priority: 1000,

  addKeyboardShortcuts() {
    return {
      "Alt-ArrowUp": ({ editor }) => editor.isEditable && moveBlock(editor, -1),
      "Alt-ArrowDown": ({ editor }) => editor.isEditable && moveBlock(editor, 1),
      "Mod-l": ({ editor }) => editor.isEditable && toggleCheckbox(editor),
      "Mod-]": ({ editor }) =>
        editor.commands.sinkListItem("listItem") || editor.commands.sinkListItem("taskItem"),
      "Mod-[": ({ editor }) =>
        editor.commands.liftListItem("listItem") || editor.commands.liftListItem("taskItem"),
      // To the end for typing on, never onto a block the next key would replace.
      "Mod-End": ({ editor }) => {
        if (!editor.isEditable) return false
        focusEnd(editor)
        return true
      },
    }
  },

  addProseMirrorPlugins() {
    const editor = this.editor
    // Set while a typed closer is handed on to the input rules, so this plugin lets it through.
    let handing = false
    return [
      new Plugin<ReadonlyArray<number>>({
        key: pairKey,
        state: {
          init: () => [],
          apply: (tr, pending) => {
            const meta: PairMeta | undefined = tr.getMeta(pairKey)
            // `remove` names a position before this transaction, so it goes before mapping.
            let next =
              meta?.remove === undefined ? pending : pending.filter((pos) => pos !== meta.remove)
            if (tr.docChanged) {
              next = next
                .map((pos) => tr.mapping.mapResult(pos))
                .filter((result) => !result.deleted)
                .map((result) => result.pos)
            }
            if (meta?.add !== undefined) next = [...next, meta.add]
            return next
          },
        },
        props: {
          handleKeyDown: (view, event) => {
            // Backspace right after an opener this plugin closed removes the closer with it, so
            // an abandoned `[[` (or `(`) leaves no `]]` behind.
            if (
              event.key === "Backspace" &&
              !(event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) &&
              editor.isEditable
            ) {
              const { state } = view
              const { from, empty } = state.selection
              const $from = state.doc.resolve(from)
              if (!empty || from - 1 < $from.start() || from + 1 > $from.end()) return false
              const before = state.doc.textBetween(from - 1, from)
              const after = state.doc.textBetween(from, from + 1)
              const pending = pairKey.getState(state) ?? []
              if (AUTO_PAIRS[before] !== after || !pending.includes(from)) return false
              event.preventDefault()
              view.dispatch(
                state.tr
                  .delete(from - 1, from + 1)
                  .setMeta(pairKey, { remove: from } satisfies PairMeta),
              )
              return true
            }
            // Ctrl/⌘+K inserts a Markdown link, as in Obsidian (the palette is Ctrl/⌘+P here).
            if (event.key.toLowerCase() !== "k" || !(event.ctrlKey || event.metaKey)) return false
            if (event.altKey || event.shiftKey || !editor.isEditable) return false
            event.preventDefault()
            event.stopPropagation()
            const { from, to, empty } = view.state.selection
            const text = empty ? "" : view.state.doc.textBetween(from, to, " ")
            // `[text](` then the address and `)`: the link input rule makes the link.
            const tr = view.state.tr.insertText(`[${text}](`, from, to)
            const caret = empty ? from + 1 : from + text.length + 3
            tr.setSelection(TextSelection.create(tr.doc, caret))
            view.dispatch(tr)
            return true
          },
          handleTextInput: (view, from, to, text, insert) => {
            if (handing || view.composing || !editor.isEditable) return false
            if (from !== to) {
              const mark = MARK_KEYS[text]
              if (mark !== undefined && view.state.schema.marks[mark] !== undefined) {
                return editor.chain().setTextSelection({ from, to }).toggleMark(mark).run()
              }
              const close = PAIRS[text]
              if (close === undefined) return false
              const tr = view.state.tr.insertText(close, to).insertText(text, from)
              tr.setSelection(TextSelection.create(tr.doc, from + 1, to + 1))
              view.dispatch(tr)
              return true
            }
            const { state } = view
            const $from = state.doc.resolve(from)
            if ($from.parent.type.spec.code === true) return false
            if (state.schema.marks.code?.isInSet($from.marks()) !== undefined) return false
            const pending = pairKey.getState(state) ?? []
            const next = state.doc.textBetween(from, Math.min(from + 1, $from.end()))
            // A closer typed where one was paired: it replaces the paired one, and the input
            // rules still see it typed (`[text](url)` becomes a link, `[[Title]]` a wikilink).
            if (CLOSERS.has(text) && next === text && pending.includes(from)) {
              view.dispatch(
                state.tr
                  .delete(from, from + 1)
                  .setMeta(pairKey, { remove: from } satisfies PairMeta),
              )
              handing = true
              try {
                const handled = view.someProp("handleTextInput", (handle) =>
                  handle(view, from, from, text, () => view.state.tr.insertText(text, from)),
                )
                if (handled !== true) view.dispatch(view.state.tr.insertText(text, from))
              } finally {
                handing = false
              }
              return true
            }
            const close = AUTO_PAIRS[text]
            // Pairs only before a space, a closer or the end of the line, as Obsidian does.
            if (close === undefined || (next !== "" && !/[\s)\]}]/.test(next))) return false
            const tr = insert().insertText(close, from + text.length)
            tr.setSelection(TextSelection.create(tr.doc, from + text.length))
            tr.setMeta(pairKey, { add: from + text.length } satisfies PairMeta)
            view.dispatch(tr)
            return true
          },
        },
      }),
    ]
  },
})
