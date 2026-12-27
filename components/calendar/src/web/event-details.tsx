/**
 * One event as people read it: when, where, who comes and what they answered, reminders, what it
 * is scheduled for and its description. In a dialog on the calendar, on its own page, as a card in
 * docs, and in the section of a task or a doc it is scheduled for. What the person may not change
 * is not offered: Edit and Delete follow the calendar's rights the server gave.
 */
import { RichText, Scoped } from "@audit/component-sdk/web/solid"
import { Button } from "@audit/kit/button"
import { SegmentedControl } from "@audit/kit/choice"
import { Dialog } from "@audit/kit/dialog"
import { EmptyState } from "@audit/kit/empty"
import { Skeleton } from "@audit/kit/skeleton"
import { Copy, Pencil, Trash2 } from "lucide-solid"
import { createSignal, For, type JSX, Show } from "solid-js"
import type { EventOccurrence, EventScope, ResponseStatus } from "../types.ts"
import { eventWrites } from "./actions.ts"
import { keys } from "./api.ts"
import { createQuery, fetchEvent, fetchInvitable, fetchLinked, useCalendar } from "./app.tsx"
import { addDays, allDayDate, parseRecurrence } from "./dates.ts"
import { answerKey, ScopeDialog } from "./event-form.tsx"
import { formatDay, formatLead, formatTime } from "./format.ts"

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

const Row = (props: { readonly label: string; readonly children: JSX.Element }) => (
  <div class="cal-detail-row">
    <dt class="cal-detail-label">{props.label}</dt>
    <dd class="cal-detail-value">{props.children}</dd>
  </div>
)

/** The event's facts and, below them, its description. */
export const EventFacts = (props: { readonly event: EventOccurrence }) => {
  const app = useCalendar()
  const { context, host, t } = app
  const invitable = createQuery(context, () => ({
    queryKey: [...keys.all, "invitable"] as const,
    queryFn: () => fetchInvitable(host),
    staleTime: 60_000,
    enabled: props.event.attendees.length > 0,
  }))
  const calendar = () => app.calendar(props.event.calendarId)
  const nameOf = (id: string) =>
    (invitable().data ?? []).find((person) => person.id === id)?.name ?? t("someone")
  const mine = () =>
    props.event.attendees.find(
      (attendee) => attendee.principalType === "user" && attendee.principalId === context.user?.id,
    )
  const repeats = () => {
    const rule = parseRecurrence(
      props.event.rrule,
      props.event.timezone,
      allDayDate(props.event.startsAt),
    )
    return rule.freq === "none" ? null : rule.freq === "custom" ? props.event.rrule : t(rule.freq)
  }
  const writes = eventWrites({ host, client: context.queryClient, t })
  return (
    <div class="cal-details">
      <dl class="cal-detail-list">
        <Row label={t("when")}>
          {whenText(props.event, context.locale, context.timeZone, t("allDay"))}
          <Show when={!props.event.allDay && props.event.timezone !== context.timeZone}>
            <span class="cal-muted"> ({props.event.timezone.replaceAll("_", " ")})</span>
          </Show>
        </Row>
        <Show when={repeats()}>{(rule) => <Row label={t("repeat")}>{rule()}</Row>}</Show>
        <Show when={calendar()}>
          {(found) => (
            <Row label={t("calendarField")}>
              <span
                class="cal-swatch"
                style={{ "--cal-color": found().color }}
                aria-hidden="true"
              />
              {found().name}
            </Row>
          )}
        </Show>
        <Show when={props.event.location !== ""}>
          <Row label={t("location")}>{props.event.location}</Row>
        </Show>
        <Show when={props.event.attendees.length > 0}>
          <Row label={t("attendees")}>
            <ul class="cal-answers">
              <For each={props.event.attendees}>
                {(attendee) => (
                  <li>
                    <span>{nameOf(attendee.principalId)}</span>
                    <span class="cal-muted">{t(answerKey(attendee.response))}</span>
                  </li>
                )}
              </For>
            </ul>
          </Row>
        </Show>
        <Show when={mine()}>
          {(attendee) => (
            <Row label={t("yourAnswer")}>
              <SegmentedControl
                label={t("yourAnswer")}
                value={attendee().response}
                options={[
                  { value: "accepted", label: t("going") },
                  { value: "tentative", label: t("maybe") },
                  { value: "declined", label: t("notGoing") },
                ]}
                onChange={(response) => writes.rsvp(props.event, response as ResponseStatus)}
              />
            </Row>
          )}
        </Show>
        <Show when={props.event.reminders.length > 0}>
          <Row label={t("reminders")}>
            {props.event.reminders
              .map((minutes) =>
                minutes === 0
                  ? t("atStart")
                  : t("before", { time: formatLead(minutes, context.locale) }),
              )
              .join(", ")}
          </Row>
        </Show>
        <Show when={props.event.links.length > 0}>
          <Row label={t("linked")}>
            <ul class="cal-links">
              <For each={props.event.links}>
                {(link) => (
                  <li>
                    <span class="cal-muted">{t(link.kind)}</span>
                    <Show
                      when={link.kind === "task"}
                      fallback={<span class="cal-link-title">{link.title}</span>}
                    >
                      <a
                        class="cal-link-title cal-link"
                        href={`/t/${link.id}`}
                        onClick={(event) => {
                          event.preventDefault()
                          context.open(`/t/${link.id}`)
                        }}
                      >
                        {link.title}
                      </a>
                    </Show>
                  </li>
                )}
              </For>
            </ul>
          </Row>
        </Show>
      </dl>
      <Show when={props.event.description !== null}>
        <section class="cal-description" aria-label={t("description")}>
          <RichText value={props.event.description} />
        </section>
      </Show>
    </div>
  )
}

/** Edit, delete and copy a link, as far as the person may. */
export const EventActions = (props: {
  readonly event: EventOccurrence
  readonly onEdit: () => void
  readonly onDeleted?: () => void
}) => {
  const app = useCalendar()
  const { context, host, t } = app
  const writes = eventWrites({ host, client: context.queryClient, t })
  const [scoping, setScoping] = createSignal(false)
  const remove = async () => {
    if (props.event.rrule !== null) return setScoping(true)
    const sure = await context.confirm({
      title: t("deleteTitle", { title: props.event.title }),
      description: t("deleteEventDescription"),
      confirmLabel: t("delete"),
      danger: true,
    })
    if (sure) writes.remove(props.event, "all", props.onDeleted)
  }
  return (
    <div class="cal-actions">
      <Show when={app.canEdit(props.event)}>
        <Button icon={Pencil} onClick={() => props.onEdit()}>
          {t("edit")}
        </Button>
      </Show>
      <Button
        icon={Copy}
        variant="ghost"
        onClick={() =>
          void host.copy(host.pageUrl(`/?event=${props.event.eventId}`)).then(
            () => host.toast.success(t("linkCopied")),
            () => host.toast.error(t("copyFailed")),
          )
        }
      >
        {t("copyLink")}
      </Button>
      <Show when={app.canDelete(props.event)}>
        <Button icon={Trash2} variant="secondary-destructive" onClick={() => void remove()}>
          {t("delete")}
        </Button>
      </Show>
      <ScopeDialog
        open={scoping()}
        deleting
        onChoose={(scope: EventScope | null) => {
          setScoping(false)
          if (scope !== null) writes.remove(props.event, scope, props.onDeleted)
        }}
      />
    </div>
  )
}

/** The event in a dialog over the calendar, as a click or `?event=` opens it. */
export const EventSheet = (props: {
  readonly event: EventOccurrence | null
  readonly onClose: () => void
  readonly onEdit: (event: EventOccurrence) => void
}) => {
  const { t } = useCalendar()
  return (
    <Dialog
      open={props.event !== null}
      onOpenChange={(open) => {
        if (!open) props.onClose()
      }}
      size="md"
      title={props.event?.title ?? ""}
    >
      <Show when={props.event}>
        {(event) => (
          <Scoped>
            <EventFacts event={event()} />
            <EventActions
              event={event()}
              onEdit={() => props.onEdit(event())}
              onDeleted={() => props.onClose()}
            />
            <span class="cal-sr">{t("event")}</span>
          </Scoped>
        )}
      </Show>
    </Dialog>
  )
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
      href={context.href(`/?event=${props.event.eventId}`)}
      style={{
        "--cal-color": useCalendar().calendar(props.event.calendarId)?.color ?? "var(--accent)",
      }}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey) return
        event.preventDefault()
        context.navigate(`/?event=${props.event.eventId}`)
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

/** The events a task or a doc is scheduled for, and a way to schedule another. */
export const LinkedEvents = (props: { readonly on: "task" | "doc"; readonly id: string }) => {
  const { context, host, t } = useCalendar()
  const linked = createQuery(context, () => ({
    queryKey: [...keys.events, "linked", props.id] as const,
    queryFn: () => fetchLinked(host, props.id),
    staleTime: 10_000,
  }))
  return (
    <div class="cal-section">
      <Show when={!linked().isPending} fallback={<Skeleton class="h-9 w-full" />}>
        <Show
          when={(linked().data ?? []).length > 0}
          fallback={<p class="cal-muted">{t("noLinkedEvents")}</p>}
        >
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
      <Button
        size="sm"
        variant="ghost"
        onClick={() => context.navigate(`/?new=1&link=${props.on}:${props.id}`)}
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
