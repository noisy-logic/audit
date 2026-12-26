import type { Editor } from "@tiptap/core"
import { act } from "@testing-library/react"
import * as plain from "@audit/web-core/test/editor"

/** `typeInto` of `@audit/web-core/test/editor`, inside `act` so React views update. */
export const typeInto = (editor: Editor, text: string) => act(() => plain.typeInto(editor, text))

/** `pasteInto` of `@audit/web-core/test/editor`, inside `act` so React views update. */
export const pasteInto = (editor: Editor, data: Readonly<Record<string, string>>): boolean => {
  let handled = false
  act(() => {
    handled = plain.pasteInto(editor, data)
  })
  return handled
}
