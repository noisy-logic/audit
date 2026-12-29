/**
 * What the doc pane and the comments view tell each other: the selection a person chose to comment
 * on, and the comment to show after a click on its highlighted text.
 */
import type { DocId } from "@audit/domain/ids"
import { createSignal } from "solid-js"

/** A selection to comment on: its anchor as Yjs relative positions, and the text it covers. */
export interface PendingComment {
  readonly docId: DocId
  readonly from: string
  readonly to: string
  readonly quote: string
}

export const [pendingComment, setPendingComment] = createSignal<PendingComment | null>(null)

/** The comment whose highlight was clicked; the view shows and focuses it, then clears this. */
export const [shownComment, setShownComment] = createSignal<string | null>(null)

/** A comment's anchor, when it has one this interface wrote (`{ from, to, quote }`). */
export const anchorOf = (
  anchor: Readonly<Record<string, unknown>> | null,
): { readonly from: string; readonly to: string; readonly quote: string } | null => {
  if (anchor === null) return null
  const { from, to, quote } = anchor
  return typeof from === "string" && typeof to === "string"
    ? { from, to, quote: typeof quote === "string" ? quote : "" }
    : null
}
