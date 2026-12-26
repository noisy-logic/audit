import { Trans, useLingui } from "@lingui/react/macro"
import { useQuery } from "@tanstack/react-query"
import { CalendarDays, Link2, MapPin, Pencil, Repeat, Users } from "lucide-react"
import type {
  CalendarSummary,
  EventOccurrence,
  ResponseStatus,
} from "@audit/domain/calendar/schema"
import type { EntityId } from "@audit/domain/ids"
import { Avatar, AvatarFallback } from "@audit/ui/avatar.tsx"
import { Button } from "@audit/ui/button.tsx"
import { SegmentedControl, SegmentedControlItem } from "@audit/ui/segmented-control.tsx"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@audit/ui/sheet.tsx"
import { EntityActionsButton } from "../actions/entity-menu.tsx"
import { useEventMutations } from "../actions/event-actions.ts"
import { initials } from "@audit/web-core/path"
import { ErrorMessage } from "../feedback.tsx"
import { EntityChip } from "../mentions/entity-chip.tsx"
import { RichText } from "../rich-text/rich-text.tsx"
import { allDayDate, addDays } from "@audit/web-core/calendar/calendar"
import { membersQuery, teamsQuery } from "@audit/web-core/queries"
import { useRecordRecent } from "../../lib/search.ts"
import { MeetingPrep } from "./meeting-prep.tsx"

/**
 * An event's details in a side sheet (full width on phones): when and where, the description,
 * attendees with their answers, linked items with their previews, and the event's actions.
 */
export function EventDetails({
  occurrence,
  calendars,
  userId,
  timezone,
  onEdit,
  onOpenChange,
}: {
  readonly occurrence: EventOccurrence | null
  readonly calendars: ReadonlyArray<CalendarSummary>
  readonly userId: string
  readonly timezone: string
  readonly onEdit: (occurrence: EventOccurrence) => void
  readonly onOpenChange: (open: boolean) => void
}) {
  return (
    <Sheet open={occurrence !== null} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full gap-0 overflow-y-auto sm:max-w-md">
        {occurrence !== null && (
          <Details
            occurrence={occurrence}
            calendars={calendars}
            userId={userId}
            timezone={timezone}
            onEdit={onEdit}
          />
        )}
      </SheetContent>
    </Sheet>
  )
}

function Details({
  occurrence,
  calendars,
  userId,
  timezone,
  onEdit,
}: {
  readonly occurrence: EventOccurrence
  readonly calendars: ReadonlyArray<CalendarSummary>
  readonly userId: string
  readonly timezone: string
  readonly onEdit: (occurrence: EventOccurrence) => void
}) {
  const { t, i18n } = useLingui()
  useRecordRecent(occurrence.eventId)
  const members = useQuery(membersQuery)
  const teams = useQuery(teamsQuery)
  const events = useEventMutations()
  const calendar = calendars.find((candidate) => candidate.id === occurrence.calendarId)

  const when = (() => {
    if (occurrence.allDay) {
      const first = allDayDate(occurrence.startsAt)
      const last = addDays(allDayDate(occurrence.endsAt), -1)
      const format = new Intl.DateTimeFormat(i18n.locale, { dateStyle: "full", timeZone: "UTC" })
      const from = format.format(new Date(`${first}T12:00:00Z`))
      return last <= first
        ? t`${from}, all day`
        : `${from} – ${format.format(new Date(`${last}T12:00:00Z`))}`
    }
    const format = new Intl.DateTimeFormat(i18n.locale, {
      dateStyle: "full",
      timeStyle: "short",
      timeZone: timezone,
    })
    return format.formatRange(occurrence.startsAt, occurrence.endsAt)
  })()

  const responseLabel = (response: ResponseStatus) => {
    switch (response) {
      case "accepted":
        return t`Going`
      case "tentative":
        return t`Maybe`
      case "declined":
        return t`Not going`
      case "needs_action":
        return t`No response`
    }
  }
  const nameOf = (type: string, id: string) =>
    type === "team"
      ? (teams.data?.find((team) => team.id === id)?.name ?? t`Team`)
      : (members.data?.find((member) => member.userId === id)?.displayName ?? t`Someone`)
  const mine = occurrence.attendees.find(
    (attendee) => attendee.principalType === "user" && attendee.principalId === userId,
  )

  return (
    <>
      <SheetHeader className="border-b border-hairline">
        <p className="flex items-center gap-2 text-sm text-fg-muted">
          <span
            aria-hidden="true"
            className="size-2.5 shrink-0 rounded-full bg-fg-muted"
            style={calendar === undefined ? undefined : { backgroundColor: calendar.color }}
          />
          {calendar?.name ?? t`Calendar`}
        </p>
        <SheetTitle className="break-words">{occurrence.title}</SheetTitle>
        <SheetDescription>{when}</SheetDescription>
        <div className="flex flex-wrap items-center gap-2 pt-2">
          <Button onClick={() => onEdit(occurrence)}>
            <Pencil aria-hidden="true" />
            <Trans>Edit</Trans>
          </Button>
          <MeetingPrep calendarId={occurrence.calendarId} />
          <EntityActionsButton
            target={{ kind: "event", event: occurrence }}
            label={t`Event actions`}
          />
        </div>
      </SheetHeader>

      <div className="grid gap-5 p-4">
        {(occurrence.rrule !== null || occurrence.location !== "") && (
          <ul className="grid gap-2 text-base">
            {occurrence.rrule !== null && (
              <li className="flex items-center gap-2">
                <Repeat aria-hidden="true" className="size-4 shrink-0 text-fg-muted" />
                <Trans>Part of a repeating series.</Trans>
              </li>
            )}
            {occurrence.location !== "" && (
              <li className="flex items-center gap-2">
                <MapPin aria-hidden="true" className="size-4 shrink-0 text-fg-muted" />
                <span className="min-w-0 break-words">{occurrence.location}</span>
              </li>
            )}
          </ul>
        )}

        {occurrence.description !== null && (
          <RichText doc={occurrence.description} variant="compact" className="text-base" />
        )}

        {mine !== undefined && (
          <section aria-labelledby="event-rsvp" className="grid gap-2">
            <h3 id="event-rsvp" className="text-sm font-medium text-fg-strong">
              <Trans>Your response</Trans>
            </h3>
            <SegmentedControl
              size="sm"
              value={mine.response}
              aria-labelledby="event-rsvp"
              onValueChange={(value) => events.rsvp(occurrence, value as ResponseStatus)}
            >
              <SegmentedControlItem value="accepted">{t`Going`}</SegmentedControlItem>
              <SegmentedControlItem value="tentative">{t`Maybe`}</SegmentedControlItem>
              <SegmentedControlItem value="declined">{t`Not going`}</SegmentedControlItem>
            </SegmentedControl>
            {events.error !== null && <ErrorMessage error={events.error} />}
          </section>
        )}

        <section aria-labelledby="event-attendees" className="grid gap-2">
          <h3
            id="event-attendees"
            className="flex items-center gap-2 text-sm font-medium text-fg-strong"
          >
            <Users aria-hidden="true" className="size-4 text-fg-muted" />
            <Trans>Attendees</Trans>
            <span className="font-normal text-fg-muted tabular-nums">
              {occurrence.attendees.length}
            </span>
          </h3>
          {occurrence.attendees.length === 0 ? (
            <p className="text-sm text-fg-muted">
              <Trans>No one is invited yet.</Trans>
            </p>
          ) : (
            <ul className="grid gap-1">
              {occurrence.attendees.map((attendee) => {
                const name = nameOf(attendee.principalType, attendee.principalId)
                return (
                  <li
                    key={`${attendee.principalType}:${attendee.principalId}`}
                    className="flex min-h-9 items-center gap-2"
                  >
                    <Avatar className="size-7" aria-hidden="true">
                      <AvatarFallback>
                        {attendee.principalType === "team" ? (
                          <Users className="size-3.5" />
                        ) : (
                          initials(name)
                        )}
                      </AvatarFallback>
                    </Avatar>
                    <span className="min-w-0 flex-1 truncate text-base">
                      {attendee.principalType === "team" ? t`Team: ${name}` : name}
                    </span>
                    {attendee.principalType === "user" && (
                      <span
                        className={`text-xs ${attendee.response === "accepted" ? "text-success" : attendee.response === "declined" ? "text-danger" : "text-fg-muted"}`}
                      >
                        {responseLabel(attendee.response)}
                      </span>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </section>

        <section aria-labelledby="event-links" className="grid gap-2">
          <h3
            id="event-links"
            className="flex items-center gap-2 text-sm font-medium text-fg-strong"
          >
            <Link2 aria-hidden="true" className="size-4 text-fg-muted" />
            <Trans>Linked items</Trans>
          </h3>
          {occurrence.links.length === 0 ? (
            <p className="text-sm text-fg-muted">
              <Trans>No linked items yet. Edit the event to link tasks and docs.</Trans>
            </p>
          ) : (
            <ul className="flex flex-wrap gap-1.5 text-base">
              {occurrence.links.map((link) => (
                <li key={`${link.kind}:${link.id}`} className="max-w-full">
                  <EntityChip
                    id={link.id as EntityId}
                    type={link.kind === "thread" ? "message" : link.kind}
                    label={link.title}
                  />
                </li>
              ))}
            </ul>
          )}
        </section>

        <p className="flex items-center gap-2 text-xs text-fg-muted">
          <CalendarDays aria-hidden="true" className="size-3.5" />
          {t`Times in ${timezone}`}
        </p>
      </div>
    </>
  )
}
