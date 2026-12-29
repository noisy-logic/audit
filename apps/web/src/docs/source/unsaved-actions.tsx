/** Retry, Copy the text, and Discard for source-mode edits that could not be saved yet. */
import { Button } from "@audit/kit/button"
import { copyText } from "@audit/web-core/actions/run"
import { t } from "@lingui/core/macro"
import { createSignal, Show } from "solid-js"

/** Retry, Copy the text, and Discard (asked twice, so it is never a slip). */
export const UnsavedSourceActions = (props: {
  readonly text: () => string
  readonly onRetry: () => void
  readonly onDiscard: () => void
  readonly busy?: boolean
}) => {
  const [confirming, setConfirming] = createSignal(false)
  return (
    <div class="flex flex-wrap gap-2">
      <Button size="sm" variant="primary" disabled={props.busy === true} onClick={props.onRetry}>
        {t`Retry`}
      </Button>
      <Button size="sm" onClick={() => copyText(props.text(), t`Text copied`)}>
        {t`Copy the text`}
      </Button>
      <Show
        when={confirming()}
        fallback={
          <Button size="sm" variant="ghost" onClick={() => setConfirming(true)}>
            {t`Discard`}
          </Button>
        }
      >
        <Button
          size="sm"
          variant="destructive"
          onClick={() => {
            setConfirming(false)
            props.onDiscard()
          }}
        >
          {t`Discard my changes for good`}
        </Button>
      </Show>
    </div>
  )
}
