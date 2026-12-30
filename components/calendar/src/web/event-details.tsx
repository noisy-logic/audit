/**
 * One event as people read it: when, where, who comes and what they answered, reminders, what it
 * is scheduled for and its description. In a dialog on the calendar and on its own page (the card
 * of docs and sections is `cards.tsx`). What the person may not change is not offered: Edit and
 * Delete follow the calendar's rights the server gave.
 */
import { RichText, Scoped } from "@audit/component-sdk/web/solid"
import { Button } from "@audit/kit/button"
import { SegmentedControl } from "@audit/kit/choice"
import { Dialog } from "@audit/kit/dialog"
import { Copy, Pencil, Trash2 } from "lucide-solid"
import { createEffect, createSignal, For, type JSX, on, Show } from "solid-js"
import type { EventLink, EventOccurrence, EventScope, ResponseStatus } from "../types.ts"
import { answerKey, eventWrites, refusal } from "./actions.ts"
import { calendarApi, keys } from "./api.ts"
import { createQuery, fetchInvitable, useCalendar } from "./app.tsx"
import { whenText } from "./cards.tsx"
import { allDayDate, parseRecurrence } from "./dates.ts"
import { ScopeDialog } from "./event-form.tsx"
import { formatLead } from "./format.ts"
import { ItemActions } from "./item-actions.tsx"
import { LinkButton, LinkedItems } from "./links.tsx"
import { calendarName } from "./names.ts"
import { fetchRange } from "./model.ts"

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
  // Linked and unlinked here at once: the dialog shows the event as it was opened, so its links
  // follow what this view did until it is opened again.
  const [links, setLinks] = createSignal<ReadonlyArray<EventLink>>(props.event.links)
  createEffect(
    on(
      () => props.event,
      (event) => setLinks(event.links),
      { defer: true },
    ),
  )
  const relink = async (link: EventLink, linked: boolean) => {
    const before = links()
    setLinks(linked ? [...before, link] : before.filter((other) => other.id !== link.id))
    try {
      const api = calendarApi(host)
      await (linked ? api.link : api.unlink)(props.event.eventId, link.kind, link.id)
      await context.queryClient.invalidateQueries({ queryKey: keys.events })
    } catch (error) {
      setLinks(before)
      host.toast.error(refusal(t, error))
    }
  }
  return (
    <div class="cal-details">
      <dl class="cal-detail-list">
        <Row label={t("when")}>
          {whenText(props.event, context.locale, context.timeZone, t("allDay"))}
          {/* Set in another zone: the reader's times name the reader's zone, and the event's own
              times follow in its zone, so neither reads as the other. */}
          <Show when={!props.event.allDay && props.event.timezone !== context.timeZone}>
            <span class="cal-muted"> ({context.timeZone.replaceAll("_", " ")})</span>
            <span class="cal-detail-also cal-muted">
              {whenText(props.event, context.locale, props.event.timezone, t("allDay"))} (
              {props.event.timezone.replaceAll("_", " ")})
            </span>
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
              {calendarName(found(), app.calendars() ?? [], t)}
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
        <Show when={links().length > 0 || app.canEdit(props.event)}>
          <Row label={t("linked")}>
            <Show when={app.canEdit(props.event)} fallback={<LinkedItems links={links()} />}>
              <LinkedItems links={links()} onRemove={(link) => void relink(link, false)} />
              <LinkButton links={links()} onPick={(link) => void relink(link, true)} />
            </Show>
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

/**
 * Edit, delete and copy a link, as far as the person may, and the actions other components have
 * for an event.
 */
export const EventActions = (props: {
  readonly event: EventOccurrence
  readonly onEdit: () => void
  readonly onDeleted?: () => void
  /** Before another component's action runs: the dialog it was picked in closes. */
  readonly onLeave?: () => void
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
          void host.copy(host.pageUrl(`/event/${props.event.eventId}`)).then(
            () => host.toast.success(t("linkCopied")),
            () => host.toast.error(t("copyFailed")),
          )
        }
      >
        <span class="cal-actions-label">{t("copyLink")}</span>
      </Button>
      <ItemActions
        place="event"
        on={{
          item: { kind: "calendar:event", id: props.event.eventId, title: props.event.title },
          // An all-day event's days are the reader's own, as the calendar shows them.
          period: props.event.allDay
            ? fetchRange(
                allDayDate(props.event.startsAt),
                Math.max(
                  1,
                  Math.round(
                    (props.event.endsAt.getTime() - props.event.startsAt.getTime()) / 86_400_000,
                  ),
                ),
                context.timeZone,
              )
            : { from: props.event.startsAt.toISOString(), to: props.event.endsAt.toISOString() },
        }}
        label={t("moreForEvent", { title: props.event.title })}
        text={t("more")}
        {...(props.onLeave === undefined ? {} : { onRun: props.onLeave })}
      />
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
  /** Deleted from here: the sheet closes, and its opener is gone with the event. */
  readonly onDeleted?: () => void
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
            {/* Opening starts on the event's facts, read first, not on a control in the middle. */}
            <section
              class="cal-sheet-start"
              tabIndex={-1}
              data-autofocus
              aria-label={event().title}
            >
              <EventFacts event={event()} />
            </section>
            <EventActions
              event={event()}
              onEdit={() => props.onEdit(event())}
              onDeleted={() => (props.onDeleted ?? props.onClose)()}
              onLeave={() => props.onClose()}
            />
            <span class="cal-sr">{t("event")}</span>
          </Scoped>
        )}
      </Show>
    </Dialog>
  )
}
