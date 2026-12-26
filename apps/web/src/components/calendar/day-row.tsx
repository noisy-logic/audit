import { Plural, useLingui } from "@lingui/react/macro"
import { useMemo, useRef } from "react"
import type { DragState } from "@audit/web-core/calendar/drag"
import { useCalendarDrag } from "./calendar-drag.ts"
import { layoutSpans, type CalendarEntry } from "@audit/web-core/calendar/model"
import { EventChip } from "./event-chip.tsx"
import type { GridHandlers } from "./time-grid.tsx"

const LANE_PX = 26
const NUMBER_PX = 28

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

/**
 * A row of consecutive days with entries as bars from their first to their last day: the all-day
 * row of the week and day views and each week of the month view. Drag across days to create an
 * all-day event, drag a bar to move it by days; a click on empty space creates on that day.
 * Lanes past `maxLanes` fold into "+N more", which opens the day.
 */
export function DayRow({
  days,
  entries,
  today,
  timezone,
  maxLanes,
  handlers,
  compact = false,
  month,
  className,
}: {
  readonly days: ReadonlyArray<string>
  readonly entries: ReadonlyArray<CalendarEntry>
  readonly today: string
  readonly timezone: string
  readonly maxLanes: number
  readonly handlers: GridHandlers
  /** The all-day row: no day numbers. */
  readonly compact?: boolean
  /** `YYYY-MM` of the month shown: days outside it are dimmed. */
  readonly month?: string
  readonly className?: string
}) {
  const { t, i18n } = useLingui()
  const rowRef = useRef<HTMLDivElement>(null)
  const placed = useMemo(() => layoutSpans(entries, days), [entries, days])
  const byId = useMemo(() => new Map(entries.map((entry) => [entry.id, entry])), [entries])
  const timeFormat = useMemo(
    () =>
      new Intl.DateTimeFormat(i18n.locale, {
        hour: "numeric",
        minute: "2-digit",
        timeZone: timezone,
      }),
    [i18n.locale, timezone],
  )
  const dateFormat = useMemo(
    () => new Intl.DateTimeFormat(i18n.locale, { dateStyle: "full", timeZone: "UTC" }),
    [i18n.locale],
  )

  const locate = (clientX: number) => {
    const rect = rowRef.current?.getBoundingClientRect()
    if (rect === undefined) return { day: 0, minute: 0 }
    return {
      day: clamp(
        Math.floor(((clientX - rect.left) / rect.width) * days.length),
        0,
        days.length - 1,
      ),
      minute: 0,
    }
  }

  const shiftOf = (state: DragState) => state.current.day - state.origin.day

  const { drag, handlers: pointer } = useCalendarDrag({
    locate: (x) => locate(x),
    canMove: (id) => {
      const entry = byId.get(id)
      return entry !== undefined && handlers.canMove(entry)
    },
    onDone: (state, element) => {
      const entry = state.entryId === undefined ? undefined : byId.get(state.entryId)
      if (entry !== undefined) {
        if (!state.moved || shiftOf(state) === 0) handlers.onOpen(entry, element)
        else handlers.onShift(entry, shiftOf(state))
        return
      }
      const a = days[Math.min(state.origin.day, state.current.day)]
      const b = days[Math.max(state.origin.day, state.current.day)]
      if (a !== undefined && b !== undefined) handlers.onCreateDays(a, b)
    },
  })

  const dragged = drag?.entryId === undefined || drag === null || !drag.moved ? undefined : drag
  const creating = drag !== null && drag.entryId === undefined && drag.moved ? drag : undefined
  const header = compact ? 4 : NUMBER_PX
  const visible = placed.filter((item) => item.lane < maxLanes)
  const lanes = Math.min(maxLanes, Math.max(0, ...placed.map((item) => item.lane + 1)))
  const hiddenOn = (index: number) =>
    placed.filter(
      (item) => item.lane >= maxLanes && item.column <= index && item.column + item.span > index,
    ).length
  const anyHidden = days.some((_, index) => hiddenOn(index) > 0)
  const height = compact
    ? header + Math.max(lanes, 1) * LANE_PX + (anyHidden ? 20 : 0) + 4
    : undefined

  return (
    <div
      ref={rowRef}
      role="presentation"
      {...pointer}
      className={`relative grid touch-pan-y select-none ${className ?? ""}`}
      style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))`, height }}
    >
      {days.map((date, index) => {
        const outside = month !== undefined && !date.startsWith(month)
        const hidden = hiddenOn(index)
        const dayName = dateFormat.format(new Date(`${date}T12:00:00Z`))
        return (
          // Each day is a group holding its number and the entries that start on it, so a screen
          // reader meets the events inside their day; the bars still draw across the week.
          <div
            key={date}
            // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a day is not a form section, which <fieldset> would announce
            role="group"
            aria-label={compact ? t`${dayName}, all day` : dayName}
            data-day={date}
            className={`relative min-w-0 border-s border-hairline first:border-s-transparent ${compact ? "" : "min-h-24"} ${outside ? "bg-recessed/60" : ""} ${creating !== undefined && index >= Math.min(creating.origin.day, creating.current.day) && index <= Math.max(creating.origin.day, creating.current.day) ? "bg-accent/10" : ""}`}
          >
            {!compact && (
              <button
                type="button"
                onClick={() => handlers.onShowDay(date)}
                aria-label={dayName}
                aria-current={date === today ? "date" : undefined}
                className={`absolute start-1 top-1 flex size-6 items-center justify-center rounded-full text-xs tabular-nums outline-none hover:bg-tint focus-visible:ring-2 focus-visible:ring-focus ${date === today ? "bg-accent font-semibold text-accent-fg hover:bg-accent" : outside ? "text-fg-muted" : "text-fg"}`}
              >
                {Number(date.slice(8))}
              </button>
            )}
            {visible
              .filter((item) => item.column === index)
              .map((item) => {
                const { entry } = item
                const timedDay = !entry.spansDays
                const time = timedDay ? timeFormat.format(entry.start) : undefined
                const day = dateFormat.format(new Date(`${entry.startDate}T12:00:00Z`))
                const range = timeFormat.formatRange(entry.start, entry.end)
                const label = timedDay
                  ? t`${entry.title}, ${day}, ${time ?? ""}`
                  : entry.kind === "task"
                    ? t`${entry.title}, due ${day}`
                    : entry.allDay
                      ? t`${entry.title}, ${day}, all day`
                      : t`${entry.title}, ${range}`
                return (
                  <EventChip
                    key={entry.id}
                    entry={entry}
                    variant={timedDay ? "dot" : "bar"}
                    label={label}
                    time={time}
                    target={handlers.targetFor(entry)}
                    dimmed={dragged?.entryId === entry.id}
                    onOpen={handlers.onOpen}
                    // Above the following days' cells, which a bar spanning several days crosses.
                    className={`absolute z-1 ${item.continuesBefore ? "rounded-s-none border-s-0" : ""} ${item.continuesAfter ? "rounded-e-none" : ""}`}
                    style={{
                      top: header + item.lane * LANE_PX,
                      insetInlineStart: 2,
                      // Every cell's box leaves out its 1 px start border: add it back per day crossed.
                      width: `calc(${item.span * 100}% + ${item.span - 5}px)`,
                    }}
                  />
                )
              })}
            {hidden > 0 && (
              <button
                type="button"
                onClick={() => handlers.onShowDay(date)}
                className="absolute inset-x-1 rounded-sm px-1 text-start text-[11px] font-medium text-fg-muted outline-none hover:bg-tint hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
                style={{ top: header + maxLanes * LANE_PX }}
              >
                <Plural value={hidden} one="+# more" other="+# more" />
              </button>
            )}
          </div>
        )
      })}
      {dragged !== undefined &&
        (() => {
          const item = placed.find((candidate) => candidate.entry.id === dragged.entryId)
          if (item === undefined) return null
          const column = clamp(item.column + shiftOf(dragged), 0, days.length - 1)
          const span = Math.min(item.span, days.length - column)
          return (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute z-10 flex h-6 items-center truncate rounded-md border-s-[3px] border-(--event) bg-[color-mix(in_oklab,var(--event)_28%,var(--surface))] px-1.5 text-xs font-medium text-fg-strong shadow-md"
              style={{
                ["--event" as string]: item.entry.color,
                top: header + Math.min(item.lane, maxLanes - 1) * LANE_PX,
                insetInlineStart: `calc(${(column / days.length) * 100}% + 2px)`,
                width: `calc(${(span / days.length) * 100}% - 4px)`,
              }}
            >
              {item.entry.title}
            </div>
          )
        })()}
    </div>
  )
}
