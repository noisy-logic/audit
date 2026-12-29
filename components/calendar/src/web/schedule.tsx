/**
 * "Schedule an event" for a task or a doc: the event's form over the page the person is on
 * (`context.overlay`), with the item's title, its project's calendar and the link named. Saved or
 * closed, the person is where they were.
 */
import type { OverlayProps, Slot } from "@audit/component-sdk/web"
import { solid } from "@audit/component-sdk/web/solid"
import { createEffect, createSignal, on, onMount } from "solid-js"
import type { ScheduleTarget } from "../types.ts"
import { refusal } from "./actions.ts"
import { CalendarScope, useCalendar } from "./app.tsx"
import { todayIn } from "./dates.ts"
import { EventDialog, type EventDraft } from "./event-form.tsx"
import { newEventStart } from "./model.ts"
import { calendarFor, fetchScheduleTarget, targetLabel } from "./schedule-target.ts"

/** Longer than the dialog takes to leave. */
const LEAVE_MS = 1_000

const Schedule = (props: OverlayProps & { readonly id: string }) => {
  const app = useCalendar()
  const { context, host, t } = app
  const [target, setTarget] = createSignal<ScheduleTarget>()
  const [draft, setDraft] = createSignal<EventDraft | null>(null)
  onMount(() =>
    fetchScheduleTarget(host, props.id).then(setTarget, (error: unknown) => {
      host.toast.error(refusal(t, error))
      props.close()
    }),
  )
  // Once both the item and the calendars are in, the form opens, once: calendars read again
  // (after a save, or while it leaves) must not open it a second time.
  let opened = false
  createEffect(
    on([target, app.calendars], ([found, calendars]) => {
      if (found === undefined || calendars === undefined || opened) return
      opened = true
      const calendarId = calendarFor(found, calendars, context.user?.id)
      // Nowhere to add an event: said, and nothing opens.
      if (calendarId === undefined) {
        host.toast.error(t("refusedForbidden"))
        return props.close()
      }
      const start = newEventStart(todayIn(context.timeZone), Date.now(), context.timeZone)
      setDraft({
        mode: "new",
        start,
        end: new Date(start.getTime() + 3_600_000),
        allDay: false,
        calendarId,
        title: found.title,
        link: { kind: found.kind, id: found.id, label: targetLabel(found) },
      })
    }),
  )
  return (
    <EventDialog
      draft={draft()}
      onClose={() => {
        setDraft(null)
        // Once the dialog has animated out and given focus back to what opened it.
        window.setTimeout(props.close, LEAVE_MS)
      }}
    />
  )
}

/** The form for an event scheduled for item `id` (a task, a doc), as an overlay slot. */
export const scheduleSlot = (id: string): Slot<OverlayProps> =>
  solid((props: OverlayProps) => (
    <CalendarScope>
      <Schedule id={id} close={props.close} />
    </CalendarScope>
  ))
