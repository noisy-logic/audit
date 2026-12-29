/**
 * The live doc editor's behaviour around TipTap: the co-editors from the connection's awareness,
 * and a new doc's template.
 */
import type { Editor, JSONContent } from "@tiptap/core"
import { findTemplate } from "@audit/editor/templates"
import { applyTemplateVars, type TemplateVars } from "@audit/editor/template-vars"
import type { CollabUser } from "../editor/collab-extensions.ts"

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
