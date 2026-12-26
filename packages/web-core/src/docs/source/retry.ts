import type * as Y from "yjs"
import type { DocId } from "@audit/domain/ids"
import { setUnsavedSource, unsavedSourceOf } from "../tabs.ts"
import { takeSourceSnapshot } from "./snapshot.ts"

/**
 * Writes a doc's kept source-mode edits the way source mode does (a version first, others' later
 * edits merged in), without opening it. Resolves `saved` once they are in the doc (or it already
 * held them), `failed` when the version or the Markdown still cannot be saved: they stay kept.
 */
export const retryUnsavedSource = async (
  docId: DocId,
  ydoc: Y.Doc,
): Promise<"saved" | "failed"> => {
  const draft = unsavedSourceOf(docId)
  if (draft === null) return "saved"
  // Loaded on retry only: the sync (y-tiptap, CodeMirror state) stays out of the docs route.
  const [{ SourceSync }, { Text }] = await Promise.all([
    import("@audit/editor/source-sync"),
    import("@codemirror/state"),
  ])
  const { promise, resolve } = Promise.withResolvers<"saved" | "failed">()
  let text = ""
  const sync = new SourceSync({
    ydoc,
    view: {
      text: () => text,
      applyRemote: (changes) => {
        text = changes.apply(Text.of(text.split("\n"))).toString()
      },
    },
    restore: draft,
    beforeFirstWrite: () => takeSourceSnapshot(docId),
    onUnsaved: (left) => setUnsavedSource(docId, left),
    onState: (state) => {
      if (state === "saved") {
        setUnsavedSource(docId, null)
        sync.destroy()
        resolve("saved")
      } else if (state === "snapshot-failed" || state === "invalid") {
        sync.destroy()
        resolve("failed")
      }
    },
  })
  text = sync.text
  if (!sync.dirty) {
    // The doc already holds them.
    setUnsavedSource(docId, null)
    sync.destroy()
    return "saved"
  }
  sync.retry()
  return promise
}
