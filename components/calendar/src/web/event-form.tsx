/**
 * The event's form, in a dialog: new from a click, a drag, `?new=1` or a task's menu, or an event
 * being edited. A recurring event asks which occurrences a change covers (`ScopeDialog`), as a
 * drag or Alt+arrows do. The description is the app's own editor (`context.richText`).
 */
import { RichTextEditor, Scoped } from "@audit/component-sdk/web/solid"
import { Button } from "@audit/kit/button"
import { Switch as Toggle } from "@audit/kit/choice"
import { Calendar } from "@audit/kit/date"
import { parseTime } from "@audit/kit/date"
import { Dialog } from "@audit/kit/dialog"
import { Field, Input, NumberField } from "@audit/kit/field"
import { Popover } from "@audit/kit/popover"
import { MultiSelect, Select } from "@audit/kit/select"
import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js"
import { createStore, unwrap } from "solid-js/store"
import type {
  AttendeeInput,
  EventInput,
  EventLink,
  EventLinkKind,
  EventOccurrence,
  EventScope,
  UpdateEventInput,
} from "../types.ts"
import { calendarApi, keys } from "./api.ts"
import { answerKey, refusal } from "./actions.ts"
import { createQuery, fetchInvitable, useCalendar } from "./app.tsx"
import { LinkButton, LinkedItems } from "./links.tsx"
import { calendarName } from "./names.ts"
import {
  addDays,
  allDayDate,
  allDayInstant,
  buildRrule,
  fromWall,
  parseRecurrence,
  type RecurrenceState,
  retargetRecurrence,
  timeZoneOptions,
  toWall,
  WEEKDAYS,
} from "./dates.ts"
import { formatDay, formatLead, formatWallTime } from "./format.ts"
import { LAST_CALENDAR_KEY, remember } from "./opening.ts"

const pad = (value: number) => String(value).padStart(2, "0")
const TIMES = Array.from(
  { length: 96 },
  (_, index) => `${pad(Math.floor(index / 4))}:${pad((index % 4) * 15)}`,
)
const REMINDER_PRESETS = [0, 5, 10, 15, 30, 60, 120, 1440, 2880, 10080]

/**
 * A time typed or picked from a list of quarter hours. The list opens with the current time at
 * its top; typing shows the times that start with what was typed. A time that is not one is
 * refused out loud, and the field keeps its time.
 */
const TimeCombo = (props: {
  readonly id: string
  readonly label: string
  readonly value: string
  readonly onChange: (value: string) => void
  readonly disabled?: boolean
}) => {
  const { context, t } = useCalendar()
  const show = (value: string) => formatWallTime(value, context.locale)
  const [text, setText] = createSignal(show(props.value))
  const [open, setOpen] = createSignal(false)
  const [typed, setTyped] = createSignal<string | null>(null)
  const [active, setActive] = createSignal(-1)
  const [error, setError] = createSignal<string | null>(null)
  let list: HTMLUListElement | undefined
  createEffect(
    on(
      () => props.value,
      (value) => setText(show(value)),
      { defer: true },
    ),
  )
  const options = createMemo(() => {
    const all = TIMES.map((value) => ({ value, label: show(value) }))
    const filter = typed()?.trim().toLowerCase()
    return filter === undefined || filter === ""
      ? all
      : all.filter(
          (option) =>
            option.label.toLowerCase().startsWith(filter) || option.value.startsWith(filter),
        )
  })
  const optionId = (index: number) => `${props.id}-option-${index}`
  const reveal = (index: number, top: boolean) => {
    queueMicrotask(() => {
      const option = list?.querySelector<HTMLElement>(`#${CSS.escape(optionId(index))}`)
      if (list === undefined || option === null || option === undefined) return
      if (top) list.scrollTop = option.offsetTop
      else option.scrollIntoView({ block: "nearest" })
    })
  }
  const openList = () => {
    setTyped(null)
    const index = TIMES.indexOf(props.value)
    setActive(index)
    setOpen(true)
    reveal(Math.max(0, index), true)
  }
  const choose = (value: string) => {
    setError(null)
    props.onChange(value)
    setText(show(value))
    setTyped(null)
    setOpen(false)
  }
  const commit = () => {
    setOpen(false)
    setTyped(null)
    const current = text().trim()
    if (current === show(props.value)) return
    const parsed = parseTime(current)
    if (parsed !== null) return choose(parsed)
    setError(t("notATime", { text: current, time: show(props.value) }))
    setText(show(props.value))
  }
  return (
    <div class="cal-combo">
      <Input
        id={props.id}
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- the ARIA combobox pattern: a typed time with a list
        role="combobox"
        aria-label={props.label}
        aria-expanded={open()}
        aria-controls={`${props.id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={open() && active() >= 0 ? optionId(active()) : undefined}
        aria-invalid={error() !== null}
        aria-describedby={error() === null ? undefined : `${props.id}-error`}
        autocomplete="off"
        disabled={props.disabled}
        value={text()}
        class="cal-time-input"
        onClick={() => (open() ? setOpen(false) : openList())}
        onInput={(event) => {
          setText(event.currentTarget.value)
          setTyped(event.currentTarget.value)
          setOpen(true)
          setActive(0)
          if (list !== undefined) list.scrollTop = 0
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          const count = options().length
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault()
            if (!open()) return openList()
            const next = Math.min(
              count - 1,
              Math.max(0, active() + (event.key === "ArrowDown" ? 1 : -1)),
            )
            setActive(next)
            reveal(next, false)
          } else if (event.key === "Enter") {
            event.preventDefault()
            const option = open() ? options()[active()] : undefined
            if (option !== undefined) choose(option.value)
            else commit()
          } else if (event.key === "Escape" && open()) {
            event.preventDefault()
            event.stopPropagation()
            setOpen(false)
          }
        }}
      />
      <Show when={open()}>
        <ul
          id={`${props.id}-list`}
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role, jsx-a11y/no-noninteractive-element-to-interactive-role -- the combobox's list
          role="listbox"
          aria-label={props.label}
          class="cal-combo-list"
          ref={(element) => (list = element)}
        >
          <For each={options()}>
            {(option, index) => (
              // oxlint-disable-next-line jsx-a11y/click-events-have-key-events -- options take keys through the combobox
              <li
                id={optionId(index())}
                // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role, jsx-a11y/no-noninteractive-element-to-interactive-role -- an option of that list
                role="option"
                aria-selected={option.value === props.value}
                data-active={index() === active() ? "" : undefined}
                class="cal-combo-option"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(option.value)}
              >
                {option.label}
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={error()}>
        <p id={`${props.id}-error`} class="cal-error" role="alert">
          {error()}
        </p>
      </Show>
    </div>
  )
}

/** A date shown in the reader's words; the kit's calendar picks another. */
const DateButton = (props: {
  readonly id: string
  readonly label: string
  readonly value: string
  readonly onChange: (value: string) => void
}) => {
  const { context } = useCalendar()
  const [open, setOpen] = createSignal(false)
  return (
    <Popover
      open={open()}
      onOpenChange={setOpen}
      label={props.label}
      placement="bottom-start"
      trigger={(trigger) => (
        <button
          {...trigger}
          id={props.id}
          type="button"
          class="cal-date-button"
          data-edge=""
          aria-label={`${props.label}, ${formatDay(props.value, context.locale)}`}
        >
          {formatDay(props.value, context.locale, "medium")}
        </button>
      )}
    >
      <Calendar
        value={props.value}
        locale={context.locale}
        onSelect={(value) => {
          props.onChange(value)
          setOpen(false)
        }}
      />
    </Popover>
  )
}

/** The three answers to "which occurrences": this, this and following, all. */
const ScopeChoice = (props: { readonly onChoose: (scope: EventScope) => void }) => {
  const { t } = useCalendar()
  return (
    <Scoped>
      <div class="cal-scope">
        <Button onClick={() => props.onChoose("this")}>{t("thisEvent")}</Button>
        <Button onClick={() => props.onChoose("following")}>{t("thisAndFollowing")}</Button>
        <Button onClick={() => props.onChoose("all")}>{t("allOccurrences")}</Button>
      </div>
    </Scoped>
  )
}

/** Asks which occurrences of a recurring event a change covers. */
export const ScopeDialog = (props: {
  readonly open: boolean
  readonly deleting?: boolean
  readonly onChoose: (scope: EventScope | null) => void
}) => {
  const { t } = useCalendar()
  const variant = () => (props.deleting === true ? "secondary-destructive" : "secondary")
  // Mounted only while asking: several forms may each hold one.
  return (
    <Show when={props.open}>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) props.onChoose(null)
        }}
        size="sm"
        title={props.deleting === true ? t("deleteRecurring") : t("editRecurring")}
        description={
          props.deleting === true ? t("deleteRecurringDescription") : t("editRecurringDescription")
        }
      >
        <Scoped>
          <div class="cal-scope">
            <Button variant={variant()} onClick={() => props.onChoose("this")}>
              {t("thisEvent")}
            </Button>
            <Button variant={variant()} onClick={() => props.onChoose("following")}>
              {t("thisAndFollowing")}
            </Button>
            <Button variant={variant()} onClick={() => props.onChoose("all")}>
              {t("allOccurrences")}
            </Button>
          </div>
        </Scoped>
      </Dialog>
    </Show>
  )
}

/** What the dialog starts from: a new event's time and place, or an event to edit. */
export type EventDraft =
  | {
      readonly mode: "new"
      readonly start: Date
      readonly end: Date
      readonly allDay: boolean
      readonly calendarId?: string | undefined
      /** Its title to start with (the task's it is scheduled for). */
      readonly title?: string | undefined
      readonly link?:
        | {
            readonly kind: EventLinkKind
            readonly id: string
            /** How the form names it: `engineering#12 Review data retention`. */
            readonly label?: string
          }
        | undefined
    }
  | { readonly mode: "edit"; readonly event: EventOccurrence }

interface FormState {
  title: string
  calendarId: string
  allDay: boolean
  timezone: string
  startDate: string
  startTime: string
  endDate: string
  endTime: string
  recurrence: RecurrenceState
  location: string
  description: unknown
  attendees: ReadonlyArray<string>
  reminders: ReadonlyArray<string>
  links: ReadonlyArray<EventLink>
}

const attendeeKey = (attendee: AttendeeInput) => `${attendee.principalType}:${attendee.principalId}`

/** The words of a description: every `text` of the editor's JSON, in order. */
const descriptionWords = (value: unknown): string => {
  if (typeof value !== "object" || value === null) return ""
  const { text, content } = value as { readonly text?: unknown; readonly content?: unknown }
  if (typeof text === "string") return text
  return Array.isArray(content) ? content.map(descriptionWords).join("\n") : ""
}

const attendeeOf = (key: string): AttendeeInput => {
  const [type = "user", id = ""] = key.split(":")
  return { principalType: type === "team" ? "team" : "user", principalId: id }
}

export const EventDialog = (props: {
  readonly draft: EventDraft | null
  readonly onClose: () => void
}) => {
  const app = useCalendar()
  const { context, host, t } = app
  let titleInput: HTMLInputElement | undefined
  const writable = () => (app.calendars() ?? []).filter((calendar) => calendar.access.edit)
  const invitable = createQuery(context, () => ({
    queryKey: [...keys.all, "invitable"] as const,
    queryFn: () => fetchInvitable(host),
    staleTime: 60_000,
    enabled: props.draft !== null,
  }))
  const initial = (draft: EventDraft): FormState => {
    if (draft.mode === "new") {
      const timezone = context.timeZone
      const start = draft.allDay
        ? { date: allDayDate(draft.start), time: "09:00" }
        : toWall(draft.start, timezone)
      const end = draft.allDay
        ? { date: allDayDate(draft.end), time: "10:00" }
        : toWall(draft.end, timezone)
      return {
        title: draft.title ?? "",
        calendarId: draft.calendarId ?? writable()[0]?.id ?? "",
        allDay: draft.allDay,
        timezone,
        startDate: start.date,
        startTime: start.time,
        endDate: end.date,
        endTime: end.time,
        recurrence: parseRecurrence(null, timezone, start.date),
        location: "",
        description: null,
        attendees: [],
        reminders: [],
        links: [],
      }
    }
    const event = draft.event
    const timezone = event.timezone
    const start = event.allDay
      ? { date: allDayDate(event.startsAt), time: "09:00" }
      : toWall(event.startsAt, timezone)
    const end = event.allDay
      ? { date: addDays(allDayDate(event.endsAt), -1), time: "10:00" }
      : toWall(event.endsAt, timezone)
    return {
      title: event.title,
      calendarId: event.calendarId,
      allDay: event.allDay,
      timezone,
      startDate: start.date,
      startTime: start.time,
      endDate: end.date < start.date ? start.date : end.date,
      endTime: end.time,
      recurrence: parseRecurrence(event.rrule, timezone, start.date),
      location: event.location,
      description: event.description,
      attendees: event.attendees.map(attendeeKey),
      reminders: event.reminders.map(String),
      links: event.links,
    }
  }
  const [form, setForm] = createStore<FormState>(
    initial({ mode: "new", start: new Date(), end: new Date(), allDay: false }),
  )
  const [errors, setErrors] = createStore<{ title?: string; end?: string; form?: string }>({})
  const [busy, setBusy] = createSignal(false)
  const [asking, setAsking] = createSignal<((scope: EventScope | null) => void) | null>(null)
  /**
   * The form as it opened, to tell whether anything changed since. The description counts by its
   * words: the editor writes its empty text back in its own shape as it starts.
   */
  let opened = ""
  const snapshot = (state: FormState) =>
    JSON.stringify({ ...state, description: descriptionWords(state.description) })
  // Escape, the close button or a click outside: changes are not thrown away without asking.
  // Cancel is the person's own choice and closes at once.
  let confirming = false
  const leave = async () => {
    if (confirming) return
    if (snapshot(unwrap(form)) !== opened) {
      confirming = true
      const discard = await context
        .confirm({
          title: t("discardTitle"),
          description: t("discardText"),
          confirmLabel: t("discard"),
          danger: true,
        })
        .finally(() => (confirming = false))
      if (!discard) return
    }
    props.onClose()
  }
  createEffect(
    on(
      () => props.draft,
      (draft) => {
        if (draft === null) return
        const fresh = initial(draft)
        setForm(fresh)
        opened = snapshot(fresh)
        setErrors({ title: undefined, end: undefined, form: undefined })
      },
    ),
  )

  const instants = () => {
    if (form.allDay) {
      return {
        startsAt: allDayInstant(form.startDate),
        endsAt: allDayInstant(addDays(form.endDate, 1)),
      }
    }
    return {
      startsAt: fromWall(form.startDate, form.startTime, form.timezone),
      endsAt: fromWall(form.endDate, form.endTime, form.timezone),
    }
  }

  const setStartDate = (date: string) => {
    const days = Math.round(
      (new Date(`${date}T00:00:00Z`).getTime() -
        new Date(`${form.startDate}T00:00:00Z`).getTime()) /
        86_400_000,
    )
    setForm({
      recurrence: retargetRecurrence(form.recurrence, form.startDate, date),
      startDate: date,
      endDate: addDays(form.endDate, days),
    })
  }

  const setStartTime = (time: string) => {
    const before = fromWall(form.startDate, form.startTime, form.timezone)
    const after = fromWall(form.startDate, time, form.timezone)
    const end = fromWall(form.endDate, form.endTime, form.timezone)
    setForm("startTime", time)
    // The event keeps its length when its start moves.
    if (before !== undefined && after !== undefined && end !== undefined) {
      const moved = toWall(
        new Date(end.getTime() + after.getTime() - before.getTime()),
        form.timezone,
      )
      setForm({ endDate: moved.date, endTime: moved.time })
    }
  }

  const setRecurrence = (change: Partial<RecurrenceState>) =>
    setForm("recurrence", { ...form.recurrence, ...change })

  const fail = (error: unknown) => setErrors("form", refusal(t, error))

  const submit = async () => {
    const draft = props.draft
    if (draft === null) return
    setErrors({ title: undefined, end: undefined, form: undefined })
    if (form.title.trim() === "") {
      setErrors("title", t("titleNeeded"))
      titleInput?.focus()
      return
    }
    const { startsAt, endsAt } = instants()
    if (startsAt === undefined || endsAt === undefined || endsAt.getTime() < startsAt.getTime()) {
      setErrors("end", t("endBeforeStart"))
      return
    }
    const rrule = buildRrule(form.recurrence, form.timezone, form.startDate)
    const api = calendarApi(host)
    const input: EventInput = {
      title: form.title.trim(),
      startsAt,
      endsAt,
      allDay: form.allDay,
      timezone: form.timezone,
      rrule,
      location: form.location.trim(),
      description: form.description ?? null,
      attendees: form.attendees.map(attendeeOf),
      reminders: form.reminders.map(Number),
    }
    setBusy(true)
    try {
      if (draft.mode === "new") {
        const created = await api.createEvent(form.calendarId, input)
        remember(LAST_CALENDAR_KEY, form.calendarId)
        const links = [
          ...(draft.link === undefined ? [] : [draft.link]),
          ...form.links.filter((link) => link.id !== draft.link?.id),
        ]
        for (const link of links) await api.link(created.eventId, link.kind, link.id)
        host.toast.success(
          t("eventAdded", {
            when: form.allDay
              ? formatDay(form.startDate, context.locale)
              : `${formatDay(form.startDate, context.locale)}, ${formatWallTime(form.startTime, context.locale)}`,
          }),
        )
      } else {
        const event = draft.event
        const before = initial(draft)
        const timed =
          before.allDay !== form.allDay ||
          before.startDate !== form.startDate ||
          before.startTime !== form.startTime ||
          before.endDate !== form.endDate ||
          before.endTime !== form.endTime ||
          before.timezone !== form.timezone
        const patch: UpdateEventInput = {
          scope: "all",
          version: event.version,
          ...(form.title.trim() === event.title ? {} : { title: input.title }),
          ...(form.calendarId === event.calendarId ? {} : { calendarId: form.calendarId }),
          ...(timed ? { startsAt, endsAt, allDay: form.allDay, timezone: form.timezone } : {}),
          ...(rrule === event.rrule ? {} : { rrule }),
          ...(input.location === event.location ? {} : { location: input.location }),
          ...(form.description === event.description ? {} : { description: input.description }),
          ...(form.attendees.join() === before.attendees.join()
            ? {}
            : { attendees: input.attendees }),
          ...(form.reminders.join() === before.reminders.join()
            ? {}
            : { reminders: input.reminders }),
        }
        let scope: EventScope = "all"
        if (event.rrule !== null) {
          const { promise, resolve } = Promise.withResolvers<EventScope | null>()
          setAsking(() => resolve)
          const chosen = await promise
          setAsking(null)
          if (chosen === null) return
          scope = chosen
        }
        await api.updateEvent(event.eventId, {
          ...patch,
          scope,
          ...(event.rrule === null ? {} : { occurrenceStart: event.occurrenceStart }),
        })
        for (const link of event.links) {
          if (!form.links.some((kept) => kept.id === link.id))
            await api.unlink(event.eventId, link.kind, link.id)
        }
        for (const link of form.links) {
          if (!event.links.some((had) => had.id === link.id))
            await api.link(event.eventId, link.kind, link.id)
        }
      }
      await context.queryClient.invalidateQueries({ queryKey: keys.events })
      props.onClose()
    } catch (error) {
      fail(error)
    } finally {
      setBusy(false)
    }
  }

  const calendarOptions = () =>
    writable().map((calendar) => ({
      value: calendar.id,
      label: calendarName(calendar, app.calendars() ?? [], t),
    }))
  const attendeeOptions = () =>
    (invitable().data ?? []).map((person) => ({
      value: `${person.type}:${person.id}`,
      label: person.name,
      ...(person.type === "user" ? { person: { name: person.name } } : {}),
    }))
  const weekdayName = (day: (typeof WEEKDAYS)[number]) =>
    formatDay(`2024-01-0${WEEKDAYS.indexOf(day) + 1}`, context.locale, "weekday")
  const repeatOptions = () => [
    { value: "none", label: t("repeatNone") },
    { value: "daily", label: t("daily") },
    { value: "weekly", label: t("weekly") },
    { value: "monthly", label: t("monthly") },
    { value: "yearly", label: t("yearly") },
    { value: "custom", label: t("custom") },
  ]
  const draftEvent = () => {
    const draft = props.draft
    return draft?.mode === "edit" ? draft.event : null
  }

  return (
    <Dialog
      open={props.draft !== null}
      onOpenChange={(open) => {
        if (open) return
        const pending = asking()
        if (pending !== null) pending(null)
        else void leave()
      }}
      // The form asks itself before changes go (`leave`): the kit's check sees typed text only.
      keepsDraft
      size={asking() === null ? "lg" : "sm"}
      title={
        asking() !== null
          ? t("editRecurring")
          : props.draft?.mode === "edit"
            ? t("editEvent")
            : t("newEvent")
      }
      description={asking() === null ? undefined : t("editRecurringDescription")}
      footer={
        <Show when={asking() === null}>
          <Button onClick={() => props.onClose()}>{t("cancel")}</Button>
          <Button variant="primary" type="submit" form="event-form" loading={busy()}>
            {t("save")}
          </Button>
        </Show>
      }
    >
      <Show
        when={asking() === null}
        fallback={<ScopeChoice onChoose={(scope) => asking()?.(scope)} />}
      >
        <Scoped>
          <form
            id="event-form"
            class="cal-form"
            noValidate
            onSubmit={(event) => {
              event.preventDefault()
              void submit()
            }}
          >
            <Field label={t("title")} error={errors.title}>
              <Input
                ref={(element) => (titleInput = element)}
                value={form.title}
                invalid={errors.title !== undefined}
                aria-invalid={errors.title !== undefined}
                onInput={(event) => setForm("title", event.currentTarget.value)}
              />
            </Field>
            <div class="cal-form-when">
              <div class="cal-form-row">
                <span class="cal-form-label">{t("starts")}</span>
                <DateButton
                  id="event-start-date"
                  label={t("startDate")}
                  value={form.startDate}
                  onChange={setStartDate}
                />
                <Show when={!form.allDay}>
                  <TimeCombo
                    id="event-start-time"
                    label={t("startTime")}
                    value={form.startTime}
                    onChange={setStartTime}
                  />
                </Show>
              </div>
              <div class="cal-form-row">
                <span class="cal-form-label">{t("ends")}</span>
                <DateButton
                  id="event-end-date"
                  label={t("endDate")}
                  value={form.endDate}
                  onChange={(date) => setForm("endDate", date)}
                />
                <Show when={!form.allDay}>
                  <TimeCombo
                    id="event-end-time"
                    label={t("endTime")}
                    value={form.endTime}
                    onChange={(time) => setForm("endTime", time)}
                  />
                </Show>
              </div>
              <Show when={errors.end}>
                <p class="cal-error" role="alert">
                  {errors.end}
                </p>
              </Show>
              <div class="cal-form-row">
                <Toggle
                  label={t("allDay")}
                  checked={form.allDay}
                  onChange={(checked) => setForm("allDay", checked)}
                />
              </div>
              <Show when={!form.allDay}>
                <Select
                  label={t("timeZone")}
                  value={form.timezone}
                  options={timeZoneOptions(form.timezone).map((zone) => ({
                    value: zone,
                    label: zone.replaceAll("_", " "),
                  }))}
                  onChange={(zone) => setForm("timezone", zone)}
                />
              </Show>
            </div>
            <div class="cal-form-group">
              <Select
                label={t("repeat")}
                value={form.recurrence.freq}
                options={repeatOptions()}
                onChange={(freq) => setRecurrence({ freq: freq as RecurrenceState["freq"] })}
              />
              <Show when={form.recurrence.freq === "weekly"}>
                <fieldset class="cal-weekdays">
                  <legend class="cal-sr">{t("onDays")}</legend>
                  <For each={WEEKDAYS}>
                    {(day) => (
                      <button
                        type="button"
                        class="cal-weekday-toggle"
                        data-edge=""
                        aria-pressed={form.recurrence.weekdays.includes(day)}
                        onClick={() =>
                          setRecurrence({
                            weekdays: form.recurrence.weekdays.includes(day)
                              ? form.recurrence.weekdays.filter((other) => other !== day)
                              : [...form.recurrence.weekdays, day],
                          })
                        }
                      >
                        {weekdayName(day)}
                      </button>
                    )}
                  </For>
                </fieldset>
              </Show>
              <Show when={form.recurrence.freq === "custom"}>
                <Field label={t("rule")}>
                  <Input
                    value={form.recurrence.custom}
                    placeholder="FREQ=WEEKLY;INTERVAL=2"
                    onInput={(event) => setRecurrence({ custom: event.currentTarget.value })}
                  />
                </Field>
              </Show>
              <Show when={form.recurrence.freq !== "none" && form.recurrence.freq !== "custom"}>
                <div class="cal-form-row">
                  <Select
                    label={t("endsRepeat")}
                    value={form.recurrence.end}
                    options={[
                      { value: "never", label: t("never") },
                      { value: "until", label: t("onDate") },
                      { value: "count", label: t("afterCount") },
                    ]}
                    onChange={(end) => setRecurrence({ end: end as RecurrenceState["end"] })}
                  />
                  <Show when={form.recurrence.end === "until"}>
                    <DateButton
                      id="event-until"
                      label={t("until")}
                      value={form.recurrence.until}
                      onChange={(date) => setRecurrence({ until: date })}
                    />
                  </Show>
                  <Show when={form.recurrence.end === "count"}>
                    <NumberField
                      label={t("times")}
                      value={form.recurrence.count}
                      min={1}
                      max={999}
                      onChange={(count) => setRecurrence({ count: count ?? 1 })}
                    />
                  </Show>
                </div>
              </Show>
            </div>
            <Select
              label={t("calendarField")}
              value={form.calendarId}
              options={calendarOptions()}
              onChange={(calendarId) => setForm("calendarId", calendarId)}
            />
            <MultiSelect
              label={t("attendees")}
              value={form.attendees}
              options={attendeeOptions()}
              placeholder={t("addPeople")}
              onChange={(attendees) => setForm("attendees", attendees)}
            />
            <Show when={draftEvent()}>
              {(event) => (
                <Show when={event().attendees.length > 0}>
                  <ul class="cal-answers" aria-label={t("answers")}>
                    <For each={event().attendees}>
                      {(attendee) => (
                        <li>
                          <span>
                            {(invitable().data ?? []).find(
                              (person) => person.id === attendee.principalId,
                            )?.name ?? t("someone")}
                          </span>
                          <span class="cal-muted">{t(answerKey(attendee.response))}</span>
                        </li>
                      )}
                    </For>
                  </ul>
                </Show>
              )}
            </Show>
            <MultiSelect
              label={t("reminders")}
              value={form.reminders}
              placeholder={t("addReminder")}
              options={REMINDER_PRESETS.map((minutes) => ({
                value: String(minutes),
                label:
                  minutes === 0
                    ? t("atStart")
                    : t("before", { time: formatLead(minutes, context.locale) }),
              }))}
              onChange={(reminders) => setForm("reminders", reminders.slice(0, 10))}
            />
            <Field label={t("location")}>
              <Input
                value={form.location}
                onInput={(event) => setForm("location", event.currentTarget.value)}
              />
            </Field>
            <div class="cal-form-group">
              <span class="cal-form-label">{t("linked")}</span>
              <LinkedItems
                links={form.links}
                onRemove={(link) =>
                  setForm("links", (links) => links.filter((other) => other.id !== link.id))
                }
              />
              <Show when={props.draft?.mode === "new" ? props.draft.link : undefined}>
                {(link) => (
                  <p class="cal-scheduled-for">
                    <span class="cal-muted">{t(link().kind)}</span>
                    <span class="cal-link-title">{link().label ?? ""}</span>
                    <span class="cal-muted">{t("linkedOnSave")}</span>
                  </p>
                )}
              </Show>
              <LinkButton
                links={form.links}
                also={
                  props.draft?.mode === "new" && props.draft.link !== undefined
                    ? [props.draft.link.id]
                    : []
                }
                onPick={(link) => setForm("links", (links) => [...links, link])}
              />
            </div>
            <div class="cal-form-group">
              <span class="cal-form-label">{t("description")}</span>
              <Show when={props.draft} keyed>
                <RichTextEditor
                  label={t("description")}
                  value={form.description}
                  placeholder={t("descriptionPlaceholder")}
                  onChange={(value) => setForm("description", value)}
                />
              </Show>
            </div>
            <Show when={errors.form}>
              <p class="cal-error" role="alert">
                {errors.form}
              </p>
            </Show>
          </form>
        </Scoped>
      </Show>
    </Dialog>
  )
}
