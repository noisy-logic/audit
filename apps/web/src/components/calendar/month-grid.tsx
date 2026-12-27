import { useLingui } from "@lingui/react/macro"
import { useMemo } from "react"
import type { CalendarEntry } from "@audit/web-core/calendar/model"
import { DayRow } from "./day-row.tsx"
import type { GridHandlers } from "./time-grid.tsx"

/**
 * Month view: six weeks of days, Monday first, each week a row of bars. The rows share the height
 * of the view; a day with more than fits shows "+N more", which opens that day.
 */
export function MonthGrid({
  days,
  month,
  entries,
  today,
  timezone,
  handlers,
}: {
  readonly days: ReadonlyArray<string>
  /** `YYYY-MM` */
  readonly month: string
  readonly entries: ReadonlyArray<CalendarEntry>
  readonly today: string
  readonly timezone: string
  readonly handlers: GridHandlers
}) {
  const { i18n } = useLingui()
  const weekday = useMemo(
    () => new Intl.DateTimeFormat(i18n.locale, { weekday: "short", timeZone: "UTC" }),
    [i18n.locale],
  )
  const weeks = useMemo(
    () =>
      Array.from({ length: days.length / 7 }, (_, index) => days.slice(index * 7, index * 7 + 7)),
    [days],
  )
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="grid grid-cols-7 border-b border-hairline" aria-hidden="true">
        {weeks[0]?.map((date) => (
          <div
            key={date}
            className="border-s border-hairline px-2 py-1.5 text-xs font-medium text-fg-muted first:border-s-0"
          >
            {weekday.format(new Date(`${date}T12:00:00Z`))}
          </div>
        ))}
      </div>
      <div className="grid min-h-0 flex-1 auto-rows-fr overflow-y-auto">
        {weeks.map((week) => (
          <DayRow
            key={week[0]}
            days={week}
            entries={entries}
            today={today}
            timezone={timezone}
            month={month}
            maxLanes={3}
            handlers={handlers}
            className="min-h-32 border-b border-hairline last:border-b-0"
          />
        ))}
      </div>
    </div>
  )
}
