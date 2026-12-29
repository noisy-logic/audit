/**
 * The calendar on the person's home, kept calm: the next few events of today and tomorrow (time,
 * colour, title), the invitations still waiting for an answer with Going, Maybe and Not going, and
 * one quiet line when there is neither. The app draws the section's title and its link to the
 * calendar. One request for the next 30 days serves both lists, from the calendar's own cache.
 */
import type { SectionProps } from "@audit/component-sdk/web"
import { solid } from "@audit/component-sdk/web/solid"
import { Button } from "@audit/kit/button"
import { ErrorState } from "@audit/kit/empty"
import { SkeletonText } from "@audit/kit/skeleton"
import { Check } from "lucide-solid"
import { createMemo, createSignal, For, Show } from "solid-js"
import type { EventOccurrence, ResponseStatus } from "../types.ts"
import { refusal } from "./actions.ts"
import { calendarApi, fetchEvents, keys } from "./api.ts"
import { CalendarScope, createQuery, useCalendar } from "./app.tsx"
import { whenText } from "./cards.tsx"
import { addDays, todayIn } from "./dates.ts"
import { formatTime } from "./format.ts"
import { type CalendarEntry, eventEntry, fetchRange, onDay } from "./model.ts"

/** How far ahead an invitation waiting for an answer is shown. */
const INVITATION_DAYS = 30
/** Events of today and tomorrow shown; the rest are one link away. */
const NEXT_EVENTS = 5
/** Invitations shown. */
const NEXT_INVITATIONS = 3

type Answer = Exclude<ResponseStatus, "needs_action">

const ANSWERS: ReadonlyArray<{ response: Answer; label: "going" | "maybe" | "notGoing" }> = [
  { response: "accepted", label: "going" },
  { response: "tentative", label: "maybe" },
  { response: "declined", label: "notGoing" },
]

/** Opens one of the calendar's pages in the app; a modified click keeps the browser's own way. */
const openOnClick = (navigate: (path: string) => void, path: string) => (event: MouseEvent) => {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  navigate(path)
}

/** An event's row: its calendar's colour, its time, its title; opens it on the calendar. */
const EventRow = (props: { readonly entry: CalendarEntry; readonly day: string }) => {
  const { context, t } = useCalendar()
  const path = () => `/?event=${props.entry.occurrence?.eventId ?? ""}`
  // A timed event that began the day before has no start on this day: it reads as all day.
  const time = () =>
    props.entry.allDay || props.entry.startDate !== props.day
      ? t("allDay")
      : formatTime(props.entry.start, context.locale, context.timeZone)
  return (
    <li class="cal-home-row" style={{ "--cal-color": props.entry.color }}>
      <span class="cal-dot" aria-hidden="true" />
      <span class="cal-home-time">{time()}</span>
      <a
        class="cal-home-title"
        dir="auto"
        href={context.href(path())}
        onClick={openOnClick(context.navigate, path())}
      >
        {props.entry.title}
      </a>
    </li>
  )
}

/** An invitation: the event, when, and the three answers; the chosen one is pressed. */
const Invitation = (props: {
  readonly event: EventOccurrence
  readonly response: ResponseStatus
  readonly onAnswer: (response: Answer) => void
}) => {
  const { context, t } = useCalendar()
  const path = () => `/?event=${props.event.eventId}`
  // Someone else's calendar, usually one the person does not list: no colour of its own.
  return (
    <li class="cal-home-invite">
      <span class="cal-home-invite-text">
        <a
          class="cal-home-title"
          dir="auto"
          href={context.href(path())}
          onClick={openOnClick(context.navigate, path())}
        >
          {props.event.title}
        </a>
        <span class="cal-muted">
          {whenText(props.event, context.locale, context.timeZone, t("allDay"))}
        </span>
      </span>
      <div
        class="cal-home-answers"
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- three buttons named together, not a form
        role="group"
        aria-label={t("answerFor", { title: props.event.title })}
      >
        <For each={ANSWERS}>
          {(answer) => (
            <Button
              size="sm"
              icon={props.response === answer.response ? Check : undefined}
              aria-pressed={props.response === answer.response}
              onClick={() => {
                if (props.response !== answer.response) props.onAnswer(answer.response)
              }}
            >
              {t(answer.label)}
            </Button>
          )}
        </For>
      </div>
    </li>
  )
}

const HomeEvents = () => {
  const app = useCalendar()
  const { context, host, t } = app
  const today = todayIn(context.timeZone)
  const days = [
    { day: today, label: t("today") },
    { day: addDays(today, 1), label: t("tomorrow") },
  ]
  const window = fetchRange(today, INVITATION_DAYS, context.timeZone)
  const events = createQuery(context, () => ({
    queryKey: keys.eventsIn(window.from, window.to),
    queryFn: () => fetchEvents(host, window.from, window.to),
    staleTime: 30_000,
  }))
  const now = Date.now()

  // Answers given here: their invitation stays, its answer pressed, until home is left, so the
  // focus stays on the button and the answer can be changed or undone in place.
  const [answered, setAnswered] = createSignal<ReadonlyMap<string, ResponseStatus>>(new Map())
  const answerOf = (eventId: string): ResponseStatus => answered().get(eventId) ?? "needs_action"

  /**
   * The next occurrence of each event waiting for the person's answer, or answered here, by event:
   * the rows follow the ids, so a refetch keeps them, and the focus in them.
   */
  const invitations = createMemo(() => {
    const me = context.user?.id
    const next = new Map<string, EventOccurrence>()
    const waiting = (events().data ?? [])
      .filter(
        (event) =>
          event.endsAt.getTime() > now &&
          event.attendees.some(
            (attendee) =>
              attendee.principalType === "user" &&
              attendee.principalId === me &&
              (attendee.response === "needs_action" || answered().has(event.eventId)),
          ),
      )
      .toSorted((a, b) => a.startsAt.getTime() - b.startsAt.getTime())
    for (const event of waiting) if (!next.has(event.eventId)) next.set(event.eventId, event)
    return next
  })

  /**
   * Today's and tomorrow's events still to come or under way, each under its first day; an
   * invitation listed below is not listed twice.
   */
  const upcoming = createMemo(() => {
    const entries = (events().data ?? [])
      .filter(
        (occurrence) => occurrence.endsAt.getTime() > now && !invitations().has(occurrence.eventId),
      )
      .map((occurrence) =>
        eventEntry(
          occurrence,
          context.timeZone,
          app.calendar(occurrence.calendarId)?.color ?? "var(--fg-subtle)",
        ),
      )
      .toSorted(
        (a, b) => Number(!a.allDay) - Number(!b.allDay) || a.start.getTime() - b.start.getTime(),
      )
    const placed = days.flatMap((group, index) =>
      entries
        .filter(
          (entry) =>
            onDay(entry, group.day) && !days.slice(0, index).some((day) => onDay(entry, day.day)),
        )
        .map((entry) => ({ entry, day: group.day })),
    )
    return { shown: placed.slice(0, NEXT_EVENTS), more: Math.max(0, placed.length - NEXT_EVENTS) }
  })

  const api = calendarApi(host)
  const answer = (event: EventOccurrence, response: ResponseStatus) => {
    const before = answerOf(event.eventId)
    setAnswered((map) => new Map(map).set(event.eventId, response))
    api.rsvp(event.eventId, response).then(
      async () => {
        await context.queryClient.invalidateQueries({ queryKey: keys.events })
        const label = ANSWERS.find((option) => option.response === response)?.label
        context.toast({
          title:
            label === undefined
              ? t("answerCleared", { title: event.title })
              : t("answered", { answer: t(label), title: event.title }),
          tone: "success",
          action: { label: t("undo"), onClick: () => answer(event, before) },
        })
      },
      (error: unknown) => {
        setAnswered((map) => new Map(map).set(event.eventId, before))
        context.toast({ title: refusal(t, error), tone: "error" })
      },
    )
  }

  const calendarLink = (text: string) => (
    <a class="cal-home-more" href={context.href("/")} onClick={openOnClick(context.navigate, "/")}>
      {text}
    </a>
  )

  return (
    <Show
      // A failed refresh keeps what was read (offline, say); only nothing at all says it failed.
      when={!events().isError || events().data !== undefined}
      fallback={
        <ErrorState
          size="sm"
          title={t("eventsFailed")}
          onRetry={() => void context.queryClient.refetchQueries({ queryKey: keys.events })}
        />
      }
    >
      <Show when={events().data !== undefined} fallback={<SkeletonText lines={3} />}>
        <Show
          when={upcoming().shown.length > 0 || invitations().size > 0}
          fallback={<p class="cal-home-quiet">{t("nothingSoon")}</p>}
        >
          <div class="cal-home">
            <For each={days}>
              {(group) => {
                const rows = () => upcoming().shown.filter((row) => row.day === group.day)
                return (
                  <Show when={rows().length > 0}>
                    <div class="cal-home-group">
                      <h3 class="cal-home-heading">{group.label}</h3>
                      <ul class="cal-home-list">
                        <For each={rows()}>
                          {(row) => <EventRow entry={row.entry} day={row.day} />}
                        </For>
                      </ul>
                    </div>
                  </Show>
                )
              }}
            </For>
            <Show when={upcoming().more > 0}>
              {calendarLink(t("moreCount", { count: upcoming().more }))}
            </Show>
            <Show when={invitations().size > 0}>
              <div class="cal-home-group">
                <h3 class="cal-home-heading">{t("invitations")}</h3>
                <ul class="cal-home-list">
                  <For each={[...invitations().keys()].slice(0, NEXT_INVITATIONS)}>
                    {(id) => (
                      <Show when={invitations().get(id)}>
                        {(event) => (
                          <Invitation
                            event={event()}
                            response={answerOf(id)}
                            onAnswer={(response) => answer(event(), response)}
                          />
                        )}
                      </Show>
                    )}
                  </For>
                </ul>
                <Show when={invitations().size > NEXT_INVITATIONS}>
                  {calendarLink(t("moreCount", { count: invitations().size - NEXT_INVITATIONS }))}
                </Show>
              </div>
            </Show>
          </div>
        </Show>
      </Show>
    </Show>
  )
}

const Home = () => (
  <CalendarScope>
    <HomeEvents />
  </CalendarScope>
)

export default solid<SectionProps>(Home)
