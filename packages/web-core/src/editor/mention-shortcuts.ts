import { Extension, InputRule, type Editor } from "@tiptap/core"
import { Plugin } from "@tiptap/pm/state"
import { readSlug, taskRef, taskRefAt } from "@audit/domain/projects/refs"
import type { MentionType } from "./mention-picker.ts"

/** A `#` and a task number, then a character that ends a ref (space or closing punctuation). */
const TYPED_REF = /#[1-9][0-9]{0,8}[\s.,;:!?)\]}"'”’»]$/u

/** What a pasted app URL on this origin names: a task by its ref, or a doc or channel by id. */
type InternalLink =
  | { readonly _tag: "entity"; readonly type: MentionType; readonly id: string }
  | { readonly _tag: "task"; readonly ref: string }

/** Reads an app URL on this origin: task, doc, or channel. Other pages are not mentionable. */
export const internalLink = (text: string, origin: string): InternalLink | null => {
  let url: URL
  try {
    url = new URL(text, origin)
  } catch {
    return null
  }
  if (url.origin !== origin) return null
  const parts = url.pathname.split("/").filter((part) => part !== "")
  const [first, project, marker, number] = parts
  if (first === "p" && marker === "t" && parts.length === 4 && number !== undefined) {
    const slug = project === undefined ? null : readSlug(decodeURIComponent(project))
    return slug !== null && /^[1-9][0-9]{0,8}$/.test(number)
      ? { _tag: "task", ref: taskRef(slug, Number(number)) }
      : null
  }
  const id = parts.at(-1)
  const kind = parts.at(-2)
  if (id === undefined || !/^[A-Za-z0-9_-]+$/.test(id)) return null
  if (kind === "docs") return { _tag: "entity", type: "doc", id }
  if (first === "c" && parts.length === 2) return { _tag: "entity", type: "channel", id }
  return null
}

/** A task link the server resolves when the text is stored, or turns back into its text. */
const taskLink = (title: string) => ({
  type: "wikilink",
  attrs: { targetType: "task", targetId: null, anchor: null, alias: null, title },
})

/**
 * `engineering#34` and `#34` typed in running text become task links once followed by a space or
 * punctuation, by the rules Markdown reads them with (`taskRefAt`); which task, if any, the
 * server answers when the text is stored, for the writer. Pasting an app URL makes a task link
 * (`/p/engineering/t/34`) or a doc or channel chip.
 */
export const MentionShortcuts = Extension.create({
  name: "mentionShortcuts",

  addInputRules() {
    return [
      new InputRule({
        find: TYPED_REF,
        handler: ({ state, range }) => {
          const { wikilink } = state.schema.nodes
          if (wikilink === undefined) return null
          const start = state.doc.resolve(range.from).start()
          // One character per inline leaf, so offsets in `text` are positions from `start`; the
          // character typed ends it.
          const text = state.doc.textBetween(start, range.to, "\n", "\uFFFC")
          const ref = taskRefAt(text.slice(0, -1), range.from - start)
          if (ref === null || ref.end !== text.length - 1) return null
          state.tr.replaceWith(
            start + ref.start,
            start + ref.end,
            wikilink.create(taskLink(text.slice(ref.start, ref.end)).attrs),
          )
        },
      }),
    ]
  },

  addProseMirrorPlugins() {
    const editor: Editor = this.editor
    return [
      new Plugin({
        props: {
          handlePaste: (_view, event) => {
            const text = event.clipboardData?.getData("text/plain").trim() ?? ""
            const link = internalLink(text, window.location.origin)
            if (link === null) return false
            event.preventDefault()
            editor
              .chain()
              .focus()
              .insertContent([
                link._tag === "task"
                  ? taskLink(link.ref)
                  : { type: "mention", attrs: { id: link.id, type: link.type, label: "" } },
                { type: "text", text: " " },
              ])
              .run()
            return true
          },
        },
      }),
    ]
  },
})
