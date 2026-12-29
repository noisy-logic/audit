/**
 * The extensions of a live document: Yjs sync with shared history and co-editors' carets. Apart
 * from `extensions.ts` so that only the collaborative editor downloads Yjs; a description, a
 * comment or a message never does.
 */
import { Extension, type AnyExtension } from "@tiptap/core"
import { defaultDeleteFilter, defaultProtectedNodes, ySyncPluginKey } from "@tiptap/y-tiptap"
import { Collaboration } from "@tiptap/extension-collaboration"
import { CollaborationCaret } from "@tiptap/extension-collaboration-caret"
import type { HocuspocusProvider } from "@hocuspocus/provider"
import type { Transaction } from "@tiptap/pm/state"
import * as Y from "yjs"
import { CaretBlock } from "./caret-block.ts"
import { caretClass } from "./caret-colours.ts"

export interface CollabUser {
  readonly name: string
  readonly color: string
}

/**
 * Extensions for a live document bound to `ydoc`, with caret presence over `provider`. Doc blocks
 * get stable ids (`BlockId`), the targets of heading and block links.
 */
export const collabExtensions = (
  base: ReadonlyArray<AnyExtension>,
  ydoc: Y.Doc,
  provider: HocuspocusProvider,
  user: CollabUser,
) => {
  // Two panes showing one doc share its Yjs document (`live-docs.ts`), and every editor
  // writes to it with the same origin. Each pane's history takes only the changes made while it
  // was applying its own transaction, so undo there never takes back what the other pane typed.
  let applying = false
  const undoManager = new Y.UndoManager(ydoc.getXmlFragment("default"), {
    trackedOrigins: new Set([ySyncPluginKey]),
    deleteFilter: (item) => defaultDeleteFilter(item, defaultProtectedNodes),
    captureTransaction: (transaction) => applying && transaction.meta.get("addToHistory") !== false,
  })
  const start = () => {
    applying = true
  }
  const PaneHistory = Extension.create({
    name: "paneHistory",
    onBeforeCreate() {
      this.editor.on("beforeTransaction", start)
    },
    onTransaction() {
      applying = false
    },
    onDestroy() {
      this.editor.off("beforeTransaction", start)
      undoManager.destroy()
      // Taking the view down, next, leaves the undo manager a way back into it (`restore`, set by
      // `Collaboration` for a view mounted again), which holds the view and all its nodes. This
      // editor is never mounted again, and its doc's Yjs document outlives it (`live-docs.ts`).
      this.editor.on("unmount", () => Reflect.deleteProperty(undoManager, "restore"))
    },
  })
  return [
    ...base.map((extension) =>
      extension.name === "blockId"
        ? extension.configure({
            updateDocument: true,
            remote: (transaction: Transaction) => transaction.getMeta(ySyncPluginKey) !== undefined,
          })
        : extension,
    ),
    Collaboration.configure({ document: ydoc, field: "default", yUndoOptions: { undoManager } }),
    PaneHistory,
    CaretBlock,
    CollaborationCaret.configure({
      provider,
      user,
      // Drawn in the reader's theme from the slot the colour names (`caret-colours.ts`).
      render: (person: Record<string, unknown>) => {
        const caret = document.createElement("span")
        caret.className = `collaboration-carets__caret ${caretClass(person["color"])}`
        const label = document.createElement("div")
        label.className = "collaboration-carets__label"
        label.textContent = typeof person["name"] === "string" ? person["name"] : ""
        caret.append(label)
        return caret
      },
      selectionRender: (person: Record<string, unknown>) => ({
        class: `collaboration-carets__selection ${caretClass(person["color"])}`,
      }),
    }),
  ]
}
