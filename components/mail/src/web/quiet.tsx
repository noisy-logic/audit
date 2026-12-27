/** Nothing to show, said on the pane itself: a pane is the card already. */
import type { Inbox } from "lucide-solid"

export const Quiet = (props: {
  readonly icon: typeof Inbox
  readonly title: string
  readonly text: string
}) => (
  <div class="mail-quiet">
    <props.icon size={40} stroke-width={1.25} aria-hidden="true" />
    <h2 class="mail-quiet-title">{props.title}</h2>
    <p>{props.text}</p>
  </div>
)
