/**
 * An event as a card: the calendar's colour, its title and when. What a doc's embed, a task's or a
 * doc's section and home show; they load this and the calendar's shared parts, nothing of the
 * calendar's page or its forms.
 */
import { lazy } from "@audit/component-sdk/web"
import { Button } from "@audit/kit/button"
import { EmptyState } from "@audit/kit/empty"
import { Skeleton } from "@audit/kit/skeleton"
import { CalendarPlus } from "lucide-solid"
import { For, Show } from "solid-js"
import type { EventOccurrence } from "../types.ts"
import { keys } from "./api.ts"
import { createQuery, fetchEvent, fetchLinked, useCalendar } from "./app.tsx"
import type { CalendarHost } from "./host.ts"
import { addDays, allDayDate } from "./dates.ts"
import { formatDay, formatTime } from "./format.ts"

/** When an event is, in the reader's words and time zone. */
export const whenText = (
  event: EventOccurrence,
  locale: string,
  timeZone: string,
  allDay: string,
): string => {
  if (event.allDay) {
    const first = allDayDate(event.startsAt)
    const last = addDays(allDayDate(event.endsAt), -1)
    return last <= first
      ? `${formatDay(first, locale)}, ${allDay}`
      : `${formatDay(first, locale, "medium")} – ${formatDay(last, locale, "medium")}`
  }
  const day = formatDay(
    new Intl.DateTimeFormat("en-CA", { timeZone }).format(event.startsAt),
    locale,
  )
  return `${day}, ${formatTime(event.startsAt, locale, timeZone)} – ${formatTime(event.endsAt, locale, timeZone)}`
}

/** One event by id, followed in the cache; `null` when hidden or deleted. */
export const useEvent = (id: () => string | undefined) => {
  const { context, host } = useCalendar()
  return createQuery(context, () => ({
    queryKey: [...keys.events, "one", id() ?? ""] as const,
    queryFn: () => fetchEvent(host, id() ?? ""),
    enabled: id() !== undefined,
    staleTime: 10_000,
  }))
}

/** A small card: the calendar's colour, the title and when. Opens the event. */
export const EventCard = (props: { readonly event: EventOccurrence }) => {
  const { context, t } = useCalendar()
  return (
    <a
      class="cal-card"
      aria-label={props.event.title}
      href={context.href(`/event/${props.event.eventId}`)}
      style={{
        "--cal-color": useCalendar().calendar(props.event.calendarId)?.color ?? "var(--accent)",
      }}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey) return
        event.preventDefault()
        context.navigate(`/event/${props.event.eventId}`)
      }}
    >
      <span class="cal-card-bar" aria-hidden="true" />
      <span class="cal-card-text">
        <span class="cal-card-title">{props.event.title}</span>
        <span class="cal-muted">
          {whenText(props.event, context.locale, context.timeZone, t("allDay"))}
        </span>
      </span>
    </a>
  )
}

/** An event drawn inside a doc (`![[event]]`). */
export const EventEmbed = (props: { readonly id: string }) => {
  const { t } = useCalendar()
  const event = useEvent(() => props.id)
  return (
    <Show when={!event().isPending} fallback={<Skeleton class="h-12 w-full" />}>
      <Show when={event().data} fallback={<p class="cal-muted">{t("eventNotFound")}</p>}>
        {(found) => <EventCard event={found()} />}
      </Show>
    </Show>
  )
}

/**
 * Made here, not in the part: the cache keeps a query's last options, and a `queryFn` made in the
 * part would keep the page it was on (a whole doc with its editor) after it left.
 */
const linkedQuery = (host: CalendarHost, id: string) => ({
  queryKey: [...keys.events, "linked", id] as const,
  queryFn: () => fetchLinked(host, id),
  staleTime: 10_000,
})

/** The events a task or a doc is scheduled for, and a way to schedule another. */
export const LinkedEvents = (props: { readonly id: string }) => {
  const { context, host, t } = useCalendar()
  const linked = createQuery(context, () => linkedQuery(host, props.id))
  return (
    <div class="cal-section">
      <Show when={!linked().isPending} fallback={<Skeleton class="h-9 w-full" />}>
        {/* None yet: the row below says what to do, as "Add a subtask" does. */}
        <Show when={(linked().data ?? []).length > 0}>
          <ul class="cal-section-list">
            <For each={linked().data}>
              {(event) => (
                <li>
                  <EventCard event={event} />
                </li>
              )}
            </For>
          </ul>
        </Show>
      </Show>
      {/* The panel's "+ Add …" row: 14 px, subtle, an icon, the width of the section. */}
      <Button
        variant="ghost"
        icon={CalendarPlus}
        class="cal-add-row"
        onClick={() =>
          void context.overlay(
            lazy(() => import("./schedule.tsx").then((module) => module.scheduleSlot(props.id))),
          )
        }
      >
        {t("scheduleEvent")}
      </Button>
    </div>
  )
}

/** Said when an address names an event the person cannot see. */
export const EventMissing = () => {
  const { t } = useCalendar()
  return (
    <EmptyState title={t("eventNotFound")} description={t("eventNotFoundDescription")} size="sm" />
  )
}
