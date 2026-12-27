/** An event's own page, `/x/calendar/event/<id>`: where its item and `[[event]]` links open. */
import type { PageProps } from "@audit/component-sdk/web"
import { Scoped, solid } from "@audit/component-sdk/web/solid"
import { Skeleton } from "@audit/kit/skeleton"
import { createEffect, createSignal, Show } from "solid-js"
import type { EventOccurrence } from "../types.ts"
import { CalendarScope, useCalendar } from "./app.tsx"
import { EventMissing, useEvent } from "./cards.tsx"
import { EventActions, EventFacts } from "./event-details.tsx"
import { EventDialog } from "./event-form.tsx"

const EventView = (props: PageProps) => {
  const { context } = useCalendar()
  const event = useEvent(() => props.params["id"])
  const [editing, setEditing] = createSignal<EventOccurrence | null>(null)
  createEffect(() => {
    const found = event().data
    if (found !== undefined && found !== null) props.setTitle(found.title)
  })
  return (
    <Show when={!event().isPending} fallback={<Skeleton class="cal-board-skeleton" />}>
      <Show when={event().data} fallback={<EventMissing />}>
        {(found) => (
          <article class="cal-event-page">
            <EventFacts event={found()} />
            <EventActions
              event={found()}
              onEdit={() => setEditing(found())}
              onDeleted={() => context.navigate("/")}
            />
            <Scoped>
              <EventDialog
                draft={editing() === null ? null : { mode: "edit", event: editing()! }}
                onClose={() => setEditing(null)}
              />
            </Scoped>
          </article>
        )}
      </Show>
    </Show>
  )
}

const EventPage = (props: PageProps) => (
  <CalendarScope>
    <EventView {...props} />
  </CalendarScope>
)

export default solid(EventPage)
