/**
 * TipTap in SolidJS. `createEditor` makes an editor owned by the current reactive owner: it is
 * destroyed with it, so a closed editor leaves no view, plugin or listener behind.
 * `useEditorState` reads editor state as a signal that changes only when the selected value does,
 * so components drawn around the editor (toolbars, menus) do not re-run on every keystroke.
 */
import { Editor, type EditorOptions } from "@tiptap/core"
import { createSignal, onCleanup, type Accessor, type Owner } from "solid-js"

/**
 * The owner each editor's surface draws under, so what is drawn into the text later (a component's
 * offered text) reads the app's contexts as the surface does.
 */
export const editorOwners = new WeakMap<Editor, Owner>()

/** Creates the editor now and destroys it with the current owner. */
export const createEditor = (options: Partial<EditorOptions>): Editor => {
  const editor = new Editor(options)
  onCleanup(() => editor.destroy())
  return editor
}

/**
 * `select(editor)` as a signal, read again after each transaction, focus and blur. Listeners are
 * notified only when `equals` says the value changed (by default `Object.is`; pass a comparison for
 * objects). Keep `select` cheap: it runs on every transaction.
 */
export const useEditorState = <T>(
  editor: Editor,
  select: (editor: Editor) => T,
  equals: (previous: T, next: T) => boolean = Object.is,
): Accessor<T> => {
  const [value, setValue] = createSignal<T>(select(editor), { equals })
  const read = () => {
    if (!editor.isDestroyed) setValue(() => select(editor))
  }
  for (const event of ["transaction", "focus", "blur"] as const) {
    editor.on(event, read)
    onCleanup(() => editor.off(event, read))
  }
  return value
}

/** Shallow equality of two flat records, for `useEditorState` selections of several flags. */
export const sameFlags = <T extends object>(a: T, b: T): boolean => {
  for (const name in a) if (!Object.is(a[name], b[name])) return false
  return true
}
