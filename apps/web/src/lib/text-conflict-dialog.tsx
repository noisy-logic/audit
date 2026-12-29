/**
 * Someone else saved this text while it was being edited here: both versions side by side, and
 * the person chooses. Closing without a choice goes back to the editing; nothing typed is lost.
 */
import { createMemo, Show, Suspense, type JSX } from "solid-js"
import { lazy } from "./lazy.ts"

export type ConflictChoice = "mine" | "theirs" | "both"

export interface TextConflictProps {
  readonly open: boolean
  /** The text saved elsewhere meanwhile. */
  readonly theirs: JSX.Element
  /** The text written here. */
  readonly mine: JSX.Element
  readonly onChoose: (choice: ConflictChoice) => void
  /** Back to the editing, with the text as it was. */
  readonly onClose: () => void
}

// Two versions of one text meet rarely: the dialog's code loads the first time they do, and stays
// so that it can close as dialogs do.
const Body = lazy(() => import("./text-conflict-body.tsx"))

export const TextConflictDialog = (props: TextConflictProps) => {
  const needed = createMemo((was: boolean) => was || props.open, false)
  return (
    <Show when={needed()}>
      <Suspense>
        <Body {...props} />
      </Suspense>
    </Show>
  )
}
