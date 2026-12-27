/**
 * The chat composer's behaviour: Enter sends and Shift+Enter breaks the line, drafts saved as
 * typing pauses, the typing signal, attached files and the `/` commands. The interface draws the
 * box, its toolbar and the menus.
 */
import { t as translate } from "@lingui/core/macro"
import { Extension, type Editor as CoreEditor } from "@tiptap/core"
import type { FileRef } from "@audit/domain/files/schema"
import type { RichDoc } from "@audit/domain/tasks/schema"
import { draftPrefix } from "../person-storage.ts"
import { writeDraft } from "./drafts.ts"
import type { SlashItem } from "../editor/slash.ts"

/** The typing signal is sent again at most this often while someone types. */
export const TYPING_REFRESH_MS = 2000
const DRAFT_SAVE_MS = 400
const FORMATTING_KEY = "audit.chatFormatting"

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

/** True when the document has no text and no embedded content. */
export const isBlankDoc = (doc: RichDoc): boolean => {
  const walk = (node: unknown): boolean => {
    if (typeof node !== "object" || node === null) return true
    const record = node as { type?: unknown; text?: unknown; content?: unknown }
    if (record.type === "image" || record.type === "fileAttachment") return false
    if (record.type === "mention" || record.type === "wikilink") return false
    if (typeof record.text === "string" && record.text.trim() !== "") return false
    return !Array.isArray(record.content) || record.content.every(walk)
  }
  return walk(doc)
}

/** Types `text` at the caret, so a picker trigger (`@`, `[[`, `/`) opens as if typed. */
export const typeAtCaret = (editor: CoreEditor, text: string) => {
  const { from } = editor.state.selection
  const before = editor.state.doc.textBetween(Math.max(0, from - 1), from, "\n", "\n")
  const lead = before === "" || /\s/.test(before) ? "" : " "
  editor
    .chain()
    .focus()
    .insertContent(lead + text)
    .run()
}

/** The chat's slash commands, in menu order; titles follow the active language. */
export const chatSlashItems = (pickFile: () => void): ReadonlyArray<SlashItem> => [
  {
    key: "bullets",
    title: translate`Bulleted list`,
    keywords: ["ul", "list"],
    run: (editor, range) => editor.chain().focus().deleteRange(range).toggleBulletList().run(),
  },
  {
    key: "numbers",
    title: translate`Numbered list`,
    keywords: ["ol", "ordered"],
    run: (editor, range) => editor.chain().focus().deleteRange(range).toggleOrderedList().run(),
  },
  {
    key: "tasks",
    title: translate`Checklist`,
    keywords: ["todo", "check"],
    run: (editor, range) => editor.chain().focus().deleteRange(range).toggleTaskList().run(),
  },
  {
    key: "quote",
    title: translate`Quote`,
    keywords: ["blockquote"],
    run: (editor, range) => editor.chain().focus().deleteRange(range).toggleBlockquote().run(),
  },
  {
    key: "code",
    title: translate`Code block`,
    keywords: ["pre", "snippet"],
    run: (editor, range) => editor.chain().focus().deleteRange(range).toggleCodeBlock().run(),
  },
  {
    key: "file",
    title: translate`Attach a file`,
    keywords: ["upload", "attach", "image"],
    run: (editor, range) => {
      editor.chain().focus().deleteRange(range).run()
      pickFile()
    },
  },
  {
    key: "mention",
    title: translate`Mention someone`,
    keywords: ["@", "person", "people"],
    run: (editor, range) => {
      editor.chain().focus().deleteRange(range).run()
      typeAtCaret(editor, "@")
    },
  },
  {
    key: "link",
    title: translate`Link a doc, task or person`,
    keywords: ["[[", "wikilink", "doc", "task"],
    run: (editor, range) => {
      editor.chain().focus().deleteRange(range).run()
      typeAtCaret(editor, "[[")
    },
  },
]

/** Whether the formatting bar was left open on this device. */
export const readFormattingOpen = (): boolean => {
  try {
    return localStorage.getItem(FORMATTING_KEY) === "open"
  } catch {
    return false
  }
}

export const saveFormattingOpen = (open: boolean): void => {
  try {
    localStorage.setItem(FORMATTING_KEY, open ? "open" : "closed")
  } catch {
    // Storage unavailable: the choice lasts until reload.
  }
}

/**
 * Keeps the composer's draft under `draftKey` while typing pauses. `close` stores a waiting draft
 * at once rather than dropping it (Escape from a thread), unless someone else has signed in
 * meanwhile; `sent` forgets it.
 */
export const createDraftSaver = (draftKey: string | undefined) => {
  let timer = 0
  let pending: { readonly doc: RichDoc; readonly person: string } | null = null
  return {
    save: (doc: RichDoc) => {
      if (draftKey === undefined) return
      window.clearTimeout(timer)
      pending = { doc, person: draftPrefix() }
      timer = window.setTimeout(() => {
        pending = null
        writeDraft(draftKey, isBlankDoc(doc) ? null : doc)
      }, DRAFT_SAVE_MS)
    },
    close: () => {
      window.clearTimeout(timer)
      const waiting = pending
      if (draftKey === undefined || waiting === null || waiting.person !== draftPrefix()) return
      writeDraft(draftKey, isBlankDoc(waiting.doc) ? null : waiting.doc)
    },
    sent: () => {
      window.clearTimeout(timer)
      pending = null
      if (draftKey !== undefined) writeDraft(draftKey, null)
    },
  }
}

/**
 * Inserts an uploaded file at the caret: an image, or a file card. Both are blocks: inserted alone
 * they stay selected, and the next insert (a space, the next file, typed text) would replace them,
 * so an empty paragraph after takes the caret.
 */
export const insertUploadedFile = (editor: CoreEditor, ref: FileRef): void => {
  const node = ref.mime.startsWith("image/")
    ? { type: "image", attrs: { src: `/files/${ref.id}`, alt: ref.name } }
    : { type: "fileAttachment", attrs: { fileId: ref.id, name: ref.name, size: ref.size } }
  editor
    .chain()
    .focus()
    .insertContentAt(editor.state.selection.to, [node, { type: "paragraph" }])
    .run()
}
