import { Trans, useLingui } from "@lingui/react/macro"
import { useLayoutEffect, useMemo, useRef } from "react"
import { CalendarPlus, CircleCheck, MapPin, Repeat } from "lucide-react"
import { Button } from "@audit/ui/button.tsx"
import { EntityContextMenu } from "../actions/entity-menu.tsx"
import { addDays } from "@audit/web-core/calendar/calendar"
import { onDay, type CalendarEntry } from "@audit/web-core/calendar/model"
import { eventStyle } from "./event-chip.tsx"
import type { GridHandlers } from "./time-grid.tsx"

/**
 * Agenda view: the days of the range that have something on them, in order, each with its entries
 * (events before task due dates; all-day first, then by start time). Opens scrolled to today when today is in the range.
 */
export function AgendaList({
  days,
  entries,
  today,
  timezone,
  handlers,
  onNew,
}: {
  readonly days: ReadonlyArray<string>
  readonly entries: ReadonlyArray<CalendarEntry>
  readonly today: string
  readonly timezone: string
  readonly handlers: GridHandlers
  readonly onNew: (() => void) | undefined
}) {
  const { t, i18n } = useLingui()
  const listRef = useRef<HTMLDivElement>(null)
  const dayFormat = useMemo(
    () =>
      new Intl.DateTimeFormat(i18n.locale, {
        weekday: "long",
        day: "numeric",
        month: "long",
        timeZone: "UTC",
      }),
    [i18n.locale],
  )
  const timeFormat = useMemo(
    () => new Intl.DateTimeFormat(i18n.locale, { timeStyle: "short", timeZone: timezone }),
    [i18n.locale, timezone],
  )
  const filled = useMemo(
    () =>
      days
        .map((date) => ({
          date,
          items: entries
            .filter((entry) => onDay(entry, date))
            .toSorted(
              (a, b) =>
                Number(a.kind === "task") - Number(b.kind === "task") ||
                Number(!a.spansDays) - Number(!b.spansDays) ||
                a.start.getTime() - b.start.getTime(),
            ),
        }))
        .filter((day) => day.items.length > 0),
    [days, entries],
  )

  const first = days[0]
  useLayoutEffect(() => {
    listRef.current?.querySelector(`[data-day="${today}"]`)?.scrollIntoView({ block: "start" })
  }, [first, today])

  if (filled.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
        <p className="text-lg font-medium text-fg-strong">{t`Nothing scheduled`}</p>
        <p className="max-w-sm text-base text-fg-muted">
          <Trans>Events and task due dates in these days show up here.</Trans>
        </p>
        {onNew !== undefined && (
          <Button variant="outline" onClick={onNew}>
            <CalendarPlus aria-hidden="true" />
            <Trans>New event</Trans>
          </Button>
        )}
      </div>
    )
  }

  const tomorrow = addDays(today, 1)
  return (
    <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto">
      {filled.map(({ date, items }) => (
        <section key={date} data-day={date} aria-labelledby={`agenda-${date}`}>
          <h3
            id={`agenda-${date}`}
            className="sticky top-0 z-10 flex items-baseline gap-2 border-b border-hairline bg-elevated px-4 py-1.5 text-sm font-medium text-fg-strong"
          >
            {date === today && <span className="text-accent">{t`Today`}</span>}
            {date === tomorrow && <span className="text-fg-muted">{t`Tomorrow`}</span>}
            <span>{dayFormat.format(new Date(`${date}T12:00:00Z`))}</span>
          </h3>
          <ul className="divide-y divide-hairline border-b border-hairline">
            {items.map((entry) => {
              const target = handlers.targetFor(entry)
              const from = timeFormat.format(entry.start)
              const to = timeFormat.format(entry.end)
              const time =
                entry.kind === "task"
                  ? t`Due`
                  : entry.allDay
                    ? t`All day`
                    : entry.spansDays
                      ? // The days show in the list; a date-and-time range would not fit.
                        t`${from} – ${to}`
                      : timeFormat.formatRange(entry.start, entry.end)
              const row = (
                <button
                  type="button"
                  style={eventStyle(entry.color)}
                  onClick={(event) => handlers.onOpen(entry, event.currentTarget)}
                  className="flex min-h-12 w-full items-start gap-3 px-4 py-2 text-start outline-none hover:bg-tint/50 focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset"
                >
                  <span className="w-20 shrink-0 pt-px text-sm text-fg-muted tabular-nums md:w-36">
                    {time}
                  </span>
                  <span
                    aria-hidden="true"
                    className="mt-0.5 h-4 w-1 shrink-0 rounded-full bg-(--event)"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5 text-base font-medium text-fg-strong">
                      {entry.kind === "task" && (
                        <CircleCheck aria-hidden="true" className="size-4 shrink-0 text-fg-muted" />
                      )}
                      <span className="min-w-0 truncate">{entry.title}</span>
                      {entry.occurrence?.rrule !== null && entry.occurrence !== undefined && (
                        <Repeat
                          aria-label={t`Repeats`}
                          className="size-3.5 shrink-0 text-fg-muted"
                        />
                      )}
                    </span>
                    {entry.location !== "" && (
                      <span className="mt-0.5 flex items-center gap-1 text-sm text-fg-muted">
                        <MapPin aria-hidden="true" className="size-3.5 shrink-0" />
                        <span className="truncate">{entry.location}</span>
                      </span>
                    )}
                  </span>
                </button>
              )
              return (
                <li key={entry.id}>
                  {target === undefined ? (
                    row
                  ) : (
                    <EntityContextMenu target={target}>{row}</EntityContextMenu>
                  )}
                </li>
              )
            })}
          </ul>
        </section>
      ))}
    </div>
  )
}
