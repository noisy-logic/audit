/**
 * The live doc editor's behaviour around TipTap: files pasted, dropped or picked become images
 * and file cards, the co-editors from the connection's awareness, and a new doc's template.
 */
import type { Editor, JSONContent, Range } from "@tiptap/core"
import type { EditorView } from "@tiptap/pm/view"
import type { DocId } from "@audit/domain/ids"
import { findTemplate } from "@audit/editor/templates"
import { applyTemplateVars, type TemplateVars } from "@audit/editor/template-vars"
import { insertBlock } from "../editor/insert-block.ts"
import type { CollabUser } from "../editor/collab-extensions.ts"
import { uploadFile } from "../upload.ts"

/**
 * Uploads `file` to the doc and puts it at `range`: an image when it is one (or the image command
 * asked for one), else a file card.
 */
export const insertDocFile = async (
  editor: Editor,
  docId: DocId,
  range: Range,
  file: File,
  accept: "image" | "file",
): Promise<void> => {
  const ref = await uploadFile(file, docId)
  insertBlock(
    editor,
    range,
    accept === "image" || ref.mime.startsWith("image/")
      ? { type: "image", attrs: { src: ref.url, alt: ref.name } }
      : { type: "fileAttachment", attrs: { fileId: ref.id, name: ref.name, size: ref.size } },
  )
}

/** Where dropped files go: the document position under the pointer, else the caret. */
export const dropRange = (view: EditorView, event: DragEvent, editor: Editor): Range => {
  const at = view.posAtCoords({ left: event.clientX, top: event.clientY })
  return {
    from: at?.pos ?? editor.state.selection.from,
    to: at?.pos ?? editor.state.selection.from,
  }
}

/** The co-editors the connection's awareness announces, with their name and caret colour. */
export const awarenessUsers = (
  states: ReadonlyMap<number, Record<string, unknown>>,
): ReadonlyArray<CollabUser> => {
  const users: CollabUser[] = []
  for (const state of states.values()) {
    const raw: unknown = state["user"]
    if (
      typeof raw === "object" &&
      raw !== null &&
      "name" in raw &&
      "color" in raw &&
      typeof raw.name === "string" &&
      typeof raw.color === "string"
    ) {
      users.push({ name: raw.name, color: raw.color })
    }
  }
  return users
}

/** Fills an empty doc with the named template, its variables (`{{date}}`…) read now. */
export const applyDocTemplate = (
  editor: Editor,
  template: string,
  vars: () => TemplateVars,
): void => {
  const found = editor.isEmpty ? findTemplate(template) : undefined
  if (found !== undefined)
    editor.commands.setContent(applyTemplateVars(found.content, vars()) as JSONContent)
}
