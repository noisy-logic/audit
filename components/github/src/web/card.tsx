/**
 * A GitHub address where people write (a task's description, a comment, a doc, a message), as the
 * host resolved it for the reader. The host updates it when the thing changes on GitHub. The
 * dialog to make a task of it loads the first time it is asked for.
 */
import type { LinkCardData, LinkCardProps } from "@audit/component-sdk/web"
import { solid } from "@audit/component-sdk/web/solid"
import { createSignal, lazy, Show } from "solid-js"
import { GitHubScope } from "./app.tsx"
import { CardView, CreateTaskButton } from "./card-view.tsx"

const CreateTaskDialog = lazy(() =>
  import("./create-task.tsx").then((module) => ({ default: module.CreateTaskDialog })),
)

const Card = (props: LinkCardProps) => {
  const [making, setMaking] = createSignal<LinkCardData | null>(null)
  return (
    <GitHubScope>
      <CardView
        url={props.url}
        view={props.view}
        variant={props.variant}
        actions={(card) => <CreateTaskButton onClick={() => setMaking(card)} />}
      />
      <Show when={making()}>
        {(card) => (
          <CreateTaskDialog
            card={card()}
            open
            onOpenChange={(open) => {
              if (!open) setMaking(null)
            }}
          />
        )}
      </Show>
    </GitHubScope>
  )
}

export default solid(Card)
