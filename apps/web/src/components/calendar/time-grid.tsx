import { useLingui } from "@lingui/react/macro"
import { useLayoutEffect, useMemo, useRef } from "react"
import { useNow } from "../../lib/use-now.ts"
import { Temporal } from "temporal-polyfill"
import type { EntityTarget } from "../actions/types.ts"
import type { DragState } from "@audit/web-core/calendar/drag"
import { useCalendarDrag } from "./calendar-drag.ts"
import {
  MINUTES_PER_DAY,
  SNAP_MINUTES,
  layoutDay,
  onDay,
  snapMinute,
  type CalendarEntry,
} from "@audit/web-core/calendar/model"
import { DayRow } from "./day-row.tsx"
import { EventChip } from "./event-chip.tsx"

/** Height of one hour in the grid. */
const HOUR_PX = 48
const GRID_PX = 24 * HOUR_PX
/** Where the grid scrolls to when it opens on a day that is not today. */
const DEFAULT_SCROLL_HOUR = 7

export interface GridHandlers {
  readonly onOpen: (entry: CalendarEntry, anchor: HTMLElement | null) => void
  /** Empty time picked (or dragged over): create an event there. */
  readonly onCreateTimed: (date: string, startMinute: number, endMinute: number) => void
  readonly onCreateDays: (firstDate: string, lastDate: string) => void
  /** A timed entry moved to another day and time, or resized. */
  readonly onRetime: (
    entry: CalendarEntry,
    date: string,
    startMinute: number,
    endMinute: number,
  ) => void
  /** A day-spanning entry or a task moved by whole days. */
  readonly onShift: (entry: CalendarEntry, days: number) => void
  readonly onShowDay: (date: string) => void
  readonly canMove: (entry: CalendarEntry) => boolean
  readonly targetFor: (entry: CalendarEntry) => EntityTarget | undefined
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

/**
 * Week and day views: a header per day, an all-day row and a 24-hour grid that scrolls inside
 * itself, with a line at the current time. Drag on empty time to create, drag an event to move it
 * (also to another day), drag its bottom edge to change its end.
 */
export function TimeGrid({
  days,
  entries,
  today,
  timezone,
  handlers,
}: {
  readonly days: ReadonlyArray<string>
  readonly entries: ReadonlyArray<CalendarEntry>
  readonly today: string
  readonly timezone: string
  readonly handlers: GridHandlers
}) {
  const { t, i18n } = useLingui()
  const scrollRef = useRef<HTMLElement>(null)
  const columnsRef = useRef<HTMLDivElement>(null)
  const timed = useMemo(() => entries.filter((entry) => !entry.spansDays), [entries])
  const spanning = useMemo(() => entries.filter((entry) => entry.spansDays), [entries])
  const byId = useMemo(() => new Map(entries.map((entry) => [entry.id, entry])), [entries])

  const now = useNow()
  const nowZoned = Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(timezone)
  const nowMinute = nowZoned.hour * 60 + nowZoned.minute

  const timeFormat = useMemo(
    () =>
      new Intl.DateTimeFormat(i18n.locale, { hour: "numeric", minute: "2-digit", timeZone: "UTC" }),
    [i18n.locale],
  )
  const dayFormat = useMemo(
    () => new Intl.DateTimeFormat(i18n.locale, { dateStyle: "full", timeZone: "UTC" }),
    [i18n.locale],
  )
  const hourFormat = useMemo(
    () => new Intl.DateTimeFormat(i18n.locale, { hour: "numeric", timeZone: "UTC" }),
    [i18n.locale],
  )
  const weekdayFormat = useMemo(
    () => new Intl.DateTimeFormat(i18n.locale, { weekday: "short", timeZone: "UTC" }),
    [i18n.locale],
  )
  // Read after the visible "Mon 21", so the button's name is the whole date.
  const monthYear = useMemo(
    () => new Intl.DateTimeFormat(i18n.locale, { month: "long", year: "numeric", timeZone: "UTC" }),
    [i18n.locale],
  )
  const clock = (minute: number) =>
    timeFormat.format(new Date(Date.UTC(2000, 0, 1, 0, minute % MINUTES_PER_DAY)))
  /** "9:00 – 10:30 AM": the shared day period said once. */
  const span = (from: number, to: number) =>
    to >= MINUTES_PER_DAY
      ? `${clock(from)} – ${clock(to)}`
      : timeFormat.formatRange(
          new Date(Date.UTC(2000, 0, 1, 0, from)),
          new Date(Date.UTC(2000, 0, 1, 0, to)),
        )

  // Open on the current time when today is shown, else at the start of the working day.
  const daysKey = days.join(",")
  useLayoutEffect(() => {
    const scroller = scrollRef.current
    if (scroller === null) return
    const hour = days.includes(today) ? Math.max(0, nowMinute / 60 - 1.5) : DEFAULT_SCROLL_HOUR
    scroller.scrollTop = hour * HOUR_PX
    // Only when the days change: the clock ticking must not scroll the grid.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [daysKey])

  const locate = (clientX: number, clientY: number) => {
    const rect = columnsRef.current?.getBoundingClientRect()
    if (rect === undefined) return { day: 0, minute: 0 }
    const day = clamp(
      Math.floor(((clientX - rect.left) / rect.width) * days.length),
      0,
      days.length - 1,
    )
    const minute = clamp(((clientY - rect.top) / GRID_PX) * MINUTES_PER_DAY, 0, MINUTES_PER_DAY)
    return { day, minute }
  }

  /** Where an entry would be while it is dragged; undefined when the drag is not about it. */
  const preview = (state: DragState) => {
    const entry = state.entryId === undefined ? undefined : byId.get(state.entryId)
    if (entry === undefined || !state.moved) return undefined
    const originDay = days.indexOf(entry.startDate)
    if (state.mode === "resize") {
      const end = clamp(
        snapMinute(state.current.minute + SNAP_MINUTES / 2),
        entry.startMinute + SNAP_MINUTES,
        MINUTES_PER_DAY,
      )
      return { entry, day: originDay, start: entry.startMinute, end }
    }
    const duration = entry.endMinute - entry.startMinute
    const delta =
      Math.round((state.current.minute - state.origin.minute) / SNAP_MINUTES) * SNAP_MINUTES
    const start = clamp(entry.startMinute + delta, 0, MINUTES_PER_DAY - duration)
    const day = clamp(originDay + state.current.day - state.origin.day, 0, days.length - 1)
    return { entry, day, start, end: start + duration }
  }

  const { drag, handlers: pointer } = useCalendarDrag({
    locate,
    canMove: (id) => {
      const entry = byId.get(id)
      return entry !== undefined && handlers.canMove(entry)
    },
    onDone: (state, element) => {
      const entry = state.entryId === undefined ? undefined : byId.get(state.entryId)
      if (entry !== undefined) {
        const moved = preview(state)
        if (moved === undefined) {
          handlers.onOpen(entry, element)
          return
        }
        const date = days[moved.day]
        if (date === undefined) return
        if (
          date !== entry.startDate ||
          moved.start !== entry.startMinute ||
          moved.end !== entry.endMinute
        ) {
          handlers.onRetime(entry, date, moved.start, moved.end)
        }
        return
      }
      const date = days[state.origin.day]
      if (date === undefined) return
      if (!state.moved || state.current.day !== state.origin.day) {
        // A click: an hour from the half hour clicked.
        const start = Math.min(Math.floor(state.origin.minute / 30) * 30, MINUTES_PER_DAY - 60)
        handlers.onCreateTimed(date, start, start + 60)
        return
      }
      const [from, to] = createSpan(state)
      handlers.onCreateTimed(date, from, to)
    },
  })

  const ghost = drag === null ? undefined : preview(drag)
  const creating =
    drag !== null && drag.mode === "create" && drag.moved && drag.current.day === drag.origin.day
      ? createSpan(drag)
      : undefined

  const columns = `3.5rem repeat(${days.length}, minmax(0, 1fr))`
  const wide = days.length > 1

  return (
    <div className={`flex min-h-0 flex-1 flex-col ${wide ? "min-w-[44rem]" : ""}`}>
      <div className="grid border-b border-hairline" style={{ gridTemplateColumns: columns }}>
        <div />
        {days.map((date) => {
          const instant = new Date(`${date}T12:00:00Z`)
          const isToday = date === today
          return (
            <button
              key={date}
              type="button"
              onClick={() => handlers.onShowDay(date)}
              aria-current={isToday ? "date" : undefined}
              className="flex min-h-11 flex-col items-center justify-center gap-0.5 border-s border-hairline py-1 text-xs text-fg-muted outline-none hover:bg-tint/50 focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset md:min-h-12"
            >
              <span>{weekdayFormat.format(instant)}</span>
              <span
                className={`flex size-7 items-center justify-center rounded-full text-base font-semibold tabular-nums ${isToday ? "bg-accent text-accent-fg" : "text-fg-strong"}`}
              >
                {Number(date.slice(8))}
              </span>
              <span className="sr-only">{monthYear.format(instant)}</span>
            </button>
          )
        })}
      </div>

      <div className="grid border-b border-hairline" style={{ gridTemplateColumns: columns }}>
        <div className="flex items-start justify-end px-2 pt-1.5 text-[11px] text-fg-muted">
          {t`All day`}
        </div>
        <div style={{ gridColumn: `2 / span ${days.length}` }}>
          <DayRow
            days={days}
            entries={spanning}
            today={today}
            timezone={timezone}
            maxLanes={3}
            compact
            handlers={handlers}
          />
        </div>
      </div>

      <section
        ref={scrollRef}
        aria-label={t`Hours`}
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- keyboard users scroll it
        tabIndex={0}
        className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset"
      >
        <div className="grid" style={{ gridTemplateColumns: columns, height: GRID_PX }}>
          <div className="relative" aria-hidden="true">
            {Array.from({ length: 23 }, (_, index) => (
              <span
                key={index}
                className="absolute end-2 -translate-y-1/2 text-[11px] text-fg-muted tabular-nums"
                style={{ top: (index + 1) * HOUR_PX }}
              >
                {hourFormat.format(new Date(Date.UTC(2000, 0, 1, index + 1)))}
              </span>
            ))}
          </div>
          <div
            ref={columnsRef}
            role="presentation"
            {...pointer}
            className="relative grid touch-pan-y select-none"
            style={{
              gridColumn: `2 / span ${days.length}`,
              gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))`,
              backgroundImage: `repeating-linear-gradient(to bottom, var(--hairline) 0 1px, transparent 1px ${HOUR_PX / 2}px, color-mix(in oklab, var(--hairline) 45%, transparent) ${HOUR_PX / 2}px ${HOUR_PX / 2 + 1}px, transparent ${HOUR_PX / 2 + 1}px ${HOUR_PX}px)`,
            }}
          >
            {days.map((date, dayIndex) => {
              const placed = layoutDay(timed.filter((entry) => onDay(entry, date)))
              const dayName = dayFormat.format(new Date(`${date}T12:00:00Z`))
              return (
                // The day's events inside a group named by the date, for screen readers.
                <div
                  key={date}
                  // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a day is not a form section, which <fieldset> would announce
                  role="group"
                  aria-label={dayName}
                  data-day={date}
                  className={`relative border-s border-hairline ${date === today ? "bg-accent/3" : ""}`}
                >
                  {placed.map(({ entry, column, columns: count }) => {
                    const top = (entry.startMinute / 60) * HOUR_PX
                    const height = Math.max(
                      ((entry.endMinute - entry.startMinute) / 60) * HOUR_PX,
                      20,
                    )
                    const time = span(entry.startMinute, entry.endMinute)
                    return (
                      <EventChip
                        key={entry.id}
                        entry={entry}
                        variant="block"
                        label={t`${entry.title}, ${dayName}, ${time}`}
                        time={height >= 36 ? time : undefined}
                        titleLines={height >= 64 ? 2 : 1}
                        target={handlers.targetFor(entry)}
                        dimmed={ghost?.entry.id === entry.id}
                        resizable={handlers.canMove(entry)}
                        onOpen={handlers.onOpen}
                        className="absolute"
                        style={{
                          top: top + 1,
                          height: height - 2,
                          insetInlineStart: `calc(${(column / count) * 100}% + 2px)`,
                          width: `calc(${100 / count}% - 4px)`,
                        }}
                      />
                    )
                  })}
                  {ghost !== undefined && ghost.day === dayIndex && (
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-x-0.5 z-10 flex flex-col rounded-md border-s-[3px] border-(--event) bg-[color-mix(in_oklab,var(--event)_28%,var(--surface))] px-1.5 py-1 text-xs text-fg-strong shadow-md"
                      style={{
                        ["--event" as string]: ghost.entry.color,
                        top: (ghost.start / 60) * HOUR_PX,
                        height: Math.max(((ghost.end - ghost.start) / 60) * HOUR_PX, 20),
                      }}
                    >
                      <span className="truncate font-medium">{ghost.entry.title}</span>
                      <span className="tabular-nums">{span(ghost.start, ghost.end)}</span>
                    </div>
                  )}
                  {creating !== undefined && drag?.origin.day === dayIndex && (
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-x-0.5 z-10 rounded-md bg-accent/20 px-1.5 py-1 text-xs text-fg-strong ring-1 ring-accent tabular-nums"
                      style={{
                        top: (creating[0] / 60) * HOUR_PX,
                        height: ((creating[1] - creating[0]) / 60) * HOUR_PX,
                      }}
                    >
                      {span(creating[0], creating[1])}
                    </div>
                  )}
                  {date === today && (
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-x-0 z-20 h-0.5 bg-danger"
                      style={{ top: (nowMinute / 60) * HOUR_PX }}
                    >
                      <span className="absolute -start-1 -top-[3px] size-2 rounded-full bg-danger" />
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      </section>
    </div>
  )
}

/** The minutes a create drag covers, snapped, at least one step long. */
const createSpan = (state: DragState): readonly [number, number] => {
  const from = snapMinute(Math.min(state.origin.minute, state.current.minute))
  const to = snapMinute(Math.max(state.origin.minute, state.current.minute) + SNAP_MINUTES)
  return [Math.min(from, MINUTES_PER_DAY - SNAP_MINUTES), Math.max(to, from + SNAP_MINUTES)]
}
