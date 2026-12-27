import { Trans, useLingui } from "@lingui/react/macro"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react"
import type { RichDoc } from "@audit/domain/tasks/schema"
import type { CalendarId } from "@audit/domain/ids"
import type {
  AttendeeInput,
  CalendarSummary,
  EventInput,
  EventOccurrence,
  EventScope,
  ResponseStatus,
  UpdateEventInput,
} from "@audit/domain/calendar/schema"
import { Button } from "@audit/ui/button.tsx"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@audit/ui/dialog.tsx"
import { Checkbox } from "@audit/ui/checkbox.tsx"
import { DateField } from "@audit/ui/date-field.tsx"
import { Input } from "@audit/ui/input.tsx"
import { TimeField } from "@audit/ui/time-field.tsx"
import { Temporal } from "temporal-polyfill"
import { Label } from "@audit/ui/label.tsx"
import { Select } from "@audit/ui/select.tsx"
import { Switch } from "@audit/ui/switch.tsx"
import { SegmentedControl, SegmentedControlItem } from "@audit/ui/segmented-control.tsx"
import { announce } from "@audit/web-core/announce"
import { callApi } from "@audit/web-core/api"
import {
  addDays,
  allDayDate,
  allDayInstant,
  buildRrule,
  defaultRecurrence,
  fromWall,
  parseRecurrence,
  retargetRecurrence,
  timeZoneOptions,
  toWall,
  type RecurrenceState,
} from "@audit/web-core/calendar/calendar"
import { membersQuery, teamsQuery } from "@audit/web-core/queries"
import { EntityActionsButton } from "../actions/entity-menu.tsx"
import { ErrorMessage } from "../feedback.tsx"
import { fieldWidth, FormFieldError, useFormCheck } from "../form.tsx"
import { useEventMutations } from "../actions/event-actions.ts"
import { RichEditor } from "../task-panel/rich-editor.tsx"
import { AttendeePicker, type AttendeeOption } from "./attendee-picker.tsx"
import { ConfirmDialog, ScopeDialog } from "./confirm-dialogs.tsx"
import { RecurrenceFields } from "./recurrence-fields.tsx"
import { LinkedItems } from "./linked-items.tsx"
import { useRecordRecent } from "../../lib/search.ts"

export type EventDialogTarget =
  | {
      readonly kind: "create"
      readonly start: Date
      readonly allDay: boolean
      /** End of a dragged range; for all-day events, the UTC midnight of the last day. */
      readonly end?: Date | undefined
    }
  | { readonly kind: "edit"; readonly occurrence: EventOccurrence }

const REMINDER_OPTIONS = [0, 5, 15, 30, 60, 1440, 10080] as const
const HOUR_MS = 60 * 60 * 1000

interface EventFormState {
  readonly calendarId: CalendarId
  readonly title: string
  readonly allDay: boolean
  readonly startDate: string
  readonly startTime: string
  readonly endDate: string
  readonly endTime: string
  readonly timezone: string
  readonly recurrence: RecurrenceState
  readonly location: string
  readonly description: RichDoc | null
  /** `user:<id>` or `team:<id>` */
  readonly attendees: ReadonlyArray<string>
  readonly reminders: ReadonlyArray<number>
}

type SaveFields = Omit<EventInput, "calendarId">

const attendeeKey = (principalType: string, principalId: string) =>
  `${principalType}:${principalId}`

/**
 * The form with its start moved: the end moves by as much, so the event keeps its length, as in
 * other calendars. Values that do not parse (a field being cleared) leave the end alone.
 */
const moveStart = (form: EventFormState, startDate: string, startTime: string): EventFormState => {
  try {
    const from = Temporal.PlainDateTime.from(`${form.startDate}T${form.startTime}`)
    const to = Temporal.PlainDateTime.from(`${form.endDate}T${form.endTime}`)
    const end = Temporal.PlainDateTime.from(`${startDate}T${startTime}`).add(from.until(to))
    return {
      ...form,
      startDate,
      startTime,
      endDate: end.toPlainDate().toString(),
      endTime: end.toPlainTime().toString({ smallestUnit: "minute" }),
    }
  } catch {
    return { ...form, startDate, startTime }
  }
}

const parseAttendeeKey = (key: string): AttendeeInput => {
  const separator = key.indexOf(":")
  return {
    principalType: key.slice(0, separator) === "team" ? "team" : "user",
    principalId: key.slice(separator + 1),
  }
}

const initialState = (
  target: EventDialogTarget,
  viewerTimezone: string,
  defaultCalendarId: CalendarId,
): EventFormState => {
  if (target.kind === "create") {
    const wall = target.allDay
      ? { date: allDayDate(target.start), time: "09:00" }
      : toWall(target.start, viewerTimezone)
    const end = toWall(target.end ?? new Date(target.start.getTime() + HOUR_MS), viewerTimezone)
    return {
      calendarId: defaultCalendarId,
      title: "",
      allDay: target.allDay,
      startDate: wall.date,
      startTime: target.allDay ? "09:00" : wall.time,
      endDate: target.allDay
        ? target.end === undefined
          ? wall.date
          : allDayDate(target.end)
        : end.date,
      endTime: target.allDay ? "10:00" : end.time,
      timezone: viewerTimezone,
      recurrence: defaultRecurrence(wall.date),
      location: "",
      description: null,
      attendees: [],
      reminders: [15],
    }
  }
  const { occurrence } = target
  const start = toWall(occurrence.startsAt, occurrence.timezone)
  const end = toWall(occurrence.endsAt, occurrence.timezone)
  const startDate = occurrence.allDay ? allDayDate(occurrence.startsAt) : start.date
  const lastDay = occurrence.allDay ? addDays(allDayDate(occurrence.endsAt), -1) : end.date
  return {
    calendarId: occurrence.calendarId,
    title: occurrence.title,
    allDay: occurrence.allDay,
    startDate,
    startTime: start.time,
    endDate: lastDay < startDate ? startDate : lastDay,
    endTime: end.time,
    timezone: occurrence.timezone,
    recurrence: parseRecurrence(occurrence.rrule, occurrence.timezone, startDate),
    location: occurrence.location,
    description: occurrence.description,
    attendees: occurrence.attendees.map((attendee) =>
      attendeeKey(attendee.principalType, attendee.principalId),
    ),
    reminders: occurrence.reminders,
  }
}

export function EventDialog({
  target,
  viewerTimezone,
  userId,
  calendars,
  defaultCalendarId,
  onOpenChange,
}: {
  readonly target: EventDialogTarget | null
  readonly viewerTimezone: string
  readonly userId: string
  readonly calendars: ReadonlyArray<CalendarSummary>
  readonly defaultCalendarId: CalendarId | null
  readonly onOpenChange: (open: boolean) => void
}) {
  return (
    <Dialog open={target !== null} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[90vh] overflow-y-auto sm:max-w-2xl"
        // However it opens (button, palette, `?new=1`, a drag on the grid), typing goes to Title.
        initialFocus={() => document.getElementById("event-title") ?? true}
      >
        {target !== null && defaultCalendarId !== null && (
          <EventForm
            target={target}
            viewerTimezone={viewerTimezone}
            userId={userId}
            calendars={calendars}
            defaultCalendarId={defaultCalendarId}
            onDone={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

/** Mounted only while the dialog is open, so its state starts fresh for every target. */
function EventForm({
  target,
  viewerTimezone,
  userId,
  calendars,
  defaultCalendarId,
  onDone,
}: {
  readonly target: EventDialogTarget
  readonly viewerTimezone: string
  readonly userId: string
  readonly calendars: ReadonlyArray<CalendarSummary>
  readonly defaultCalendarId: CalendarId
  readonly onDone: () => void
}) {
  const { t, i18n } = useLingui()
  const queryClient = useQueryClient()
  const [form, setForm] = useState(() => initialState(target, viewerTimezone, defaultCalendarId))
  // The date pickers mark today in the reader's time zone, not the browser's or UTC.
  const [today] = useState(() => toWall(new Date(), viewerTimezone).date)
  const check = useFormCheck()
  // The form can mount after the dialog opened (its calendars still loading, as from `?new=1`),
  // past the dialog's own first focus: Title takes it then.
  useEffect(() => {
    document.getElementById("event-title")?.focus()
  }, [])
  const [scopeAction, setScopeAction] = useState<"edit" | "delete" | null>(null)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  useRecordRecent(target?.kind === "edit" ? target.occurrence.eventId : null)
  const members = useQuery(membersQuery)
  const teams = useQuery(teamsQuery)

  const occurrence = target.kind === "edit" ? target.occurrence : null
  const recurring = occurrence !== null && occurrence.rrule !== null
  const timezones = timeZoneOptions(form.timezone)

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ["calendar-events"] })
    await queryClient.invalidateQueries({ queryKey: ["calendars"] })
  }

  /** Builds the save fields, or shows what is wrong under its field and returns `null`. */
  const fieldsFromForm = (): SaveFields | null => {
    const fail = (id: string, message: string) => {
      check.fail(id, message)
      return null
    }
    if (form.title.trim() === "") return fail("event-title", t`Enter a title.`)
    const { startDate, endDate } = form
    let startsAt: Date | undefined
    let endsAt: Date | undefined
    if (form.allDay) {
      if (endDate < startDate) {
        return fail("event-end-date", t`The end date cannot be before the start date.`)
      }
      startsAt = allDayInstant(startDate)
      endsAt = allDayInstant(addDays(endDate, 1))
    } else {
      startsAt = fromWall(startDate, form.startTime, form.timezone)
      endsAt = fromWall(endDate, form.endTime, form.timezone)
      if (startsAt === undefined || endsAt === undefined) {
        return fail("event-start-date", t`Enter a valid start and end.`)
      }
      if (endsAt.getTime() < startsAt.getTime()) {
        return fail("event-end-date", t`The end cannot be before the start.`)
      }
    }
    if (form.recurrence.end === "until" && form.recurrence.until < startDate) {
      return fail("event-repeat-until", t`The repeat end date is before the start.`)
    }
    return {
      title: form.title.trim(),
      startsAt,
      endsAt,
      allDay: form.allDay,
      timezone: form.timezone,
      rrule: buildRrule(form.recurrence, form.timezone, startDate),
      location: form.location.trim(),
      description: form.description,
      attendees: form.attendees.map(parseAttendeeKey),
      reminders: [...form.reminders],
    }
  }

  const save = useMutation({
    mutationFn: async (args: {
      readonly fields: SaveFields
      readonly scope: EventScope | null
    }) => {
      if (occurrence === null) {
        await callApi((api) =>
          api.calendar.createEvent({
            params: { calendarId: form.calendarId },
            payload: { ...args.fields, calendarId: form.calendarId },
          }),
        )
        return
      }
      const scope = args.scope ?? "all"
      const { fields } = args
      // "this" overrides one occurrence: series-level fields stay as they are.
      const seriesFields =
        scope === "this"
          ? {}
          : { timezone: fields.timezone, rrule: fields.rrule, calendarId: form.calendarId }
      const payload: UpdateEventInput = {
        scope,
        occurrenceStart: occurrence.occurrenceStart,
        version: occurrence.version,
        title: fields.title,
        startsAt: fields.startsAt,
        endsAt: fields.endsAt,
        allDay: fields.allDay,
        location: fields.location,
        description: fields.description,
        attendees: fields.attendees,
        reminders: fields.reminders,
        ...seriesFields,
      }
      await callApi((api) =>
        api.calendar.updateEvent({ params: { eventId: occurrence.eventId }, payload }),
      )
    },
    onSuccess: async () => {
      await refresh()
      announce(occurrence === null ? t`Event created` : t`Event saved`)
      onDone()
    },
  })

  const events = useEventMutations()

  const mine = occurrence?.attendees.find(
    (attendee) => attendee.principalType === "user" && attendee.principalId === userId,
  )

  /** Response label for an attendee the event already lists; `undefined` when not an attendee. */
  const responseLabel = (key: string): string | undefined => {
    const attendee = occurrence?.attendees.find(
      (candidate) => attendeeKey(candidate.principalType, candidate.principalId) === key,
    )
    if (attendee === undefined) return undefined
    switch (attendee.response) {
      case "accepted":
        return t`Accepted`
      case "tentative":
        return t`Maybe`
      case "declined":
        return t`Declined`
      case "needs_action":
        return t`No response`
    }
  }

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!check.check(event.currentTarget)) return
    const fields = fieldsFromForm()
    if (fields === null) return
    if (recurring) {
      setScopeAction("edit")
      setPendingFields(fields)
      return
    }
    save.mutate({ fields, scope: null })
  }

  const [pendingFields, setPendingFields] = useState<SaveFields | null>(null)

  const attendeeOptions = useMemo<ReadonlyArray<AttendeeOption>>(
    () => [
      ...(members.data ?? [])
        .filter((member) => member.deactivatedAt === null)
        .map((member) => ({
          key: attendeeKey("user", member.userId),
          label: member.displayName,
          detail: member.email,
          team: false,
        })),
      ...(teams.data ?? []).map((team) => ({
        key: attendeeKey("team", team.id),
        label: team.name,
        detail: t`Team`,
        team: true,
      })),
    ],
    [members.data, teams.data, t],
  )
  // Chips for people invited before they left the workspace.
  const formerName = (key: string) =>
    members.data?.find((member) => attendeeKey("user", member.userId) === key)?.displayName ??
    t`Former member`

  // The last start date entered: the repeat defaults follow it when it changes.
  const lastStart = useRef(form.startDate)
  const changeStart = (startDate: string) => {
    const previous = lastStart.current
    if (startDate !== "") lastStart.current = startDate
    setForm((prev) => ({
      ...moveStart(prev, startDate, prev.startTime),
      recurrence: retargetRecurrence(prev.recurrence, previous, startDate),
    }))
  }

  const toggleReminder = (minutes: number, checked: boolean) =>
    setForm((prev) => ({
      ...prev,
      reminders: checked
        ? [...prev.reminders, minutes].sort((a, b) => a - b)
        : prev.reminders.filter((item) => item !== minutes),
    }))

  const reminderLabel = (minutes: number) => {
    switch (minutes) {
      case 0:
        return t`At start`
      case 5:
        return t`5 minutes before`
      case 15:
        return t`15 minutes before`
      case 30:
        return t`30 minutes before`
      case 60:
        return t`1 hour before`
      case 1440:
        return t`1 day before`
      default:
        return t`1 week before`
    }
  }

  const pending = save.isPending || events.pending
  const mutationError = save.error ?? events.error

  return (
    <>
      <DialogHeader>
        <div className="flex items-start justify-between gap-2">
          <div className="grid min-w-0 gap-1.5">
            <DialogTitle>
              {occurrence === null ? <Trans>New event</Trans> : <Trans>Edit event</Trans>}
            </DialogTitle>
            <DialogDescription>
              {recurring ? (
                <Trans>Part of a repeating series.</Trans>
              ) : (
                <Trans>One-time event.</Trans>
              )}
            </DialogDescription>
          </div>
          {occurrence !== null && (
            <EntityActionsButton
              target={{ kind: "event", event: occurrence }}
              label={t`Event actions`}
            />
          )}
        </div>
      </DialogHeader>

      <form id="event-form" className="grid gap-4" noValidate onSubmit={onSubmit}>
        <div className="grid min-w-0 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <div className="space-y-2 sm:col-span-2">
            <Label htmlFor="event-title">
              <span>{t`Title`}</span>
            </Label>
            <Input
              id="event-title"
              required
              maxLength={300}
              value={form.title}
              {...check.invalid("event-title")}
              onChange={(e) => {
                check.clear("event-title")
                setForm({ ...form, title: e.currentTarget.value })
              }}
            />
            <FormFieldError id="event-title" error={check.errorFor("event-title")} />
          </div>

          {/* A gap, not space-y: the select's hidden input comes last and would leave a margin
              under the select, and All day centres on the select's row. */}
          <div className="flex flex-col gap-2">
            <Label htmlFor="event-calendar">
              <span>{t`Calendar`}</span>
            </Label>
            <Select
              value={form.calendarId}
              onValueChange={(value) => setForm({ ...form, calendarId: value as CalendarId })}
              id="event-calendar"
              className="w-full"
              options={calendars.map((calendar) => ({ value: calendar.id, label: calendar.name }))}
            />
          </div>

          <div className="flex items-center gap-2 self-end sm:h-(--control-md)">
            <Switch
              id="event-allday"
              checked={form.allDay}
              onCheckedChange={(checked) => setForm({ ...form, allDay: checked })}
            />
            <Label htmlFor="event-allday">
              <span>{t`All day`}</span>
            </Label>
          </div>

          <div className="space-y-2">
            <Label htmlFor="event-start-date">
              <span>{t`Starts`}</span>
            </Label>
            <div className="flex min-w-0 flex-wrap gap-2">
              <DateField
                id="event-start-date"
                today={today}
                className="min-w-0 flex-1"
                value={form.startDate}
                {...check.invalid("event-start-date")}
                onValueChange={(value) => {
                  check.clear("event-start-date")
                  changeStart(value)
                }}
              />
              {!form.allDay && (
                <TimeField
                  aria-label={t`Start time`}
                  className="min-w-0 flex-1"
                  value={form.startTime}
                  onValueChange={(value) =>
                    setForm((prev) => moveStart(prev, prev.startDate, value))
                  }
                />
              )}
            </div>
            <FormFieldError id="event-start-date" error={check.errorFor("event-start-date")} />
          </div>

          <div className="space-y-2">
            <Label htmlFor="event-end-date">
              <span>{t`Ends`}</span>
            </Label>
            <div className="flex min-w-0 flex-wrap gap-2">
              <DateField
                id="event-end-date"
                today={today}
                className="min-w-0 flex-1"
                value={form.endDate}
                {...check.invalid("event-end-date")}
                onValueChange={(value) => {
                  check.clear("event-end-date")
                  setForm({ ...form, endDate: value })
                }}
              />
              {!form.allDay && (
                <TimeField
                  aria-label={t`End time`}
                  className="min-w-0 flex-1"
                  value={form.endTime}
                  onValueChange={(value) => {
                    check.clear("event-end-date")
                    setForm({ ...form, endTime: value })
                  }}
                />
              )}
            </div>
            <FormFieldError id="event-end-date" error={check.errorFor("event-end-date")} />
          </div>

          <div className="space-y-2 sm:col-span-2">
            <Label htmlFor="event-timezone">
              <span>{t`Time zone`}</span>
            </Label>
            <Select
              value={form.timezone}
              onValueChange={(value) => setForm({ ...form, timezone: value })}
              id="event-timezone"
              className={fieldWidth.sm}
              options={timezones.map((zone) => ({ value: zone, label: zone }))}
            />
          </div>
        </div>

        <RecurrenceFields
          id="event-repeat"
          value={form.recurrence}
          locale={i18n.locale}
          onChange={(recurrence) => setForm({ ...form, recurrence })}
          today={today}
          check={check}
        />

        <div className="space-y-2">
          <Label htmlFor="event-location">
            <span>{t`Location`}</span>
          </Label>
          <Input
            id="event-location"
            maxLength={300}
            value={form.location}
            onChange={(e) => setForm({ ...form, location: e.currentTarget.value })}
          />
        </div>

        <div className="space-y-2">
          <Label>
            <span>{t`Description`}</span>
          </Label>
          <RichEditor
            value={form.description}
            label={t`Description`}
            onChange={(description) => setForm({ ...form, description })}
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="event-attendees">
            <span>{t`Attendees`}</span>
          </Label>
          {members.isError || teams.isError ? (
            <ErrorMessage
              error={members.error ?? teams.error}
              size="sm"
              onRetry={() => {
                void members.refetch()
                void teams.refetch()
              }}
            />
          ) : (
            <AttendeePicker
              id="event-attendees"
              options={attendeeOptions}
              value={form.attendees}
              labelOf={formerName}
              responseOf={responseLabel}
              onChange={(attendees) => setForm((prev) => ({ ...prev, attendees }))}
            />
          )}
        </div>

        {mine !== undefined && (
          <div className="space-y-2">
            <Label>
              <span>{t`Your response`}</span>
            </Label>
            <SegmentedControl
              size="sm"
              value={mine.response}
              onValueChange={(value) => {
                if (occurrence !== null) {
                  events.rsvp(occurrence, value as ResponseStatus)
                }
              }}
              aria-label={t`Your response`}
            >
              <SegmentedControlItem value="accepted">{t`Accept`}</SegmentedControlItem>
              <SegmentedControlItem value="tentative">{t`Maybe`}</SegmentedControlItem>
              <SegmentedControlItem value="declined">{t`Decline`}</SegmentedControlItem>
            </SegmentedControl>
          </div>
        )}

        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">
            <Trans>Reminders</Trans>
          </legend>
          <div className="flex flex-wrap gap-3">
            {REMINDER_OPTIONS.map((minutes) => (
              <label key={minutes} className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={form.reminders.includes(minutes)}
                  onCheckedChange={(checked) => toggleReminder(minutes, checked === true)}
                />
                <span>{reminderLabel(minutes)}</span>
              </label>
            ))}
          </div>
        </fieldset>

        {mutationError !== null && <ErrorMessage error={mutationError} />}
      </form>

      {occurrence !== null ? (
        <LinkedItems eventId={occurrence.eventId} links={occurrence.links} />
      ) : (
        <p className="text-sm text-fg-muted">
          <Trans>Save the event first to link tasks and docs.</Trans>
        </p>
      )}

      <DialogFooter className="sticky bottom-0 z-10 flex-wrap sm:justify-between">
        <div>
          {occurrence !== null && (
            <Button
              type="button"
              variant="destructive"
              disabled={pending}
              onClick={() => (recurring ? setScopeAction("delete") : setConfirmingDelete(true))}
            >
              <Trans>Delete</Trans>
            </Button>
          )}
        </div>
        <div className="flex gap-2">
          <Button type="button" variant="ghost" onClick={onDone}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" form="event-form" disabled={pending}>
            <Trans>Save</Trans>
          </Button>
        </div>
      </DialogFooter>

      {scopeAction === "edit" && pendingFields !== null && (
        <ScopeDialog
          open
          action="edit"
          recurring
          pending={pending}
          error={null}
          onChoose={(scope) => save.mutate({ fields: pendingFields, scope })}
          onOpenChange={(open) => {
            if (!open) setScopeAction(null)
          }}
        />
      )}
      {scopeAction === "delete" && occurrence !== null && (
        <ScopeDialog
          open
          action="delete"
          recurring
          pending={pending}
          error={events.error}
          onChoose={(scope) => events.remove(occurrence, scope, onDone)}
          onOpenChange={(open) => {
            if (!open) setScopeAction(null)
          }}
        />
      )}
      <ConfirmDialog
        open={confirmingDelete}
        title={t`Delete event`}
        description={t`This action cannot be undone.`}
        confirmLabel={t`Delete`}
        pending={pending}
        error={events.error}
        onConfirm={() => {
          if (occurrence !== null) events.remove(occurrence, "all", onDone)
        }}
        onOpenChange={setConfirmingDelete}
      />
    </>
  )
}
