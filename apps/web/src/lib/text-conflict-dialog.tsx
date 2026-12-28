/**
 * Someone else saved this text while it was being edited here: both versions side by side, and
 * the person chooses. Closing without a choice goes back to the editing; nothing typed is lost.
 */
import { Button } from "@audit/kit/button"
import { Dialog } from "@audit/kit/dialog"
import { t } from "@lingui/core/macro"
import type { JSX } from "solid-js"

export type ConflictChoice = "mine" | "theirs" | "both"

export const TextConflictDialog = (props: {
  readonly open: boolean
  /** The text saved elsewhere meanwhile. */
  readonly theirs: JSX.Element
  /** The text written here. */
  readonly mine: JSX.Element
  readonly onChoose: (choice: ConflictChoice) => void
  /** Back to the editing, with the text as it was. */
  readonly onClose: () => void
}) => (
  <Dialog
    open={props.open}
    onOpenChange={(open) => {
      if (!open) props.onClose()
    }}
    size="lg"
    title={t`This text changed while you were editing`}
    description={t`Someone saved another version meanwhile. Choose what to keep; your text stays here until you do.`}
    footer={
      <>
        <Button onClick={() => props.onChoose("theirs")}>{t`Take theirs`}</Button>
        <Button onClick={() => props.onChoose("both")}>{t`Keep both`}</Button>
        <Button variant="primary" onClick={() => props.onChoose("mine")}>
          {t`Keep mine`}
        </Button>
      </>
    }
  >
    <div class="grid gap-4 md:grid-cols-2">
      <section aria-label={t`Their version`} class="flex min-w-0 flex-col gap-1.5">
        <h3 class="text-sm font-medium text-fg-subtle">{t`Their version`}</h3>
        <div class="min-w-0 rounded-lg px-3 py-2 ring-1 ring-hairline" dir="auto">
          {props.theirs}
        </div>
      </section>
      <section aria-label={t`Your version`} class="flex min-w-0 flex-col gap-1.5">
        <h3 class="text-sm font-medium text-fg-subtle">{t`Your version`}</h3>
        <div class="min-w-0 rounded-lg px-3 py-2 ring-1 ring-hairline" dir="auto">
          {props.mine}
        </div>
      </section>
    </div>
    <p class="mt-3 text-sm text-fg-subtle">{t`Keep both puts their text first, then yours.`}</p>
  </Dialog>
)
