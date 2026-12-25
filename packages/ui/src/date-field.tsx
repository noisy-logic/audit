import { useLingui } from "@lingui/react/macro"
import { cn } from "cn"
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react"
import { useRef, useState, type KeyboardEvent } from "react"
import { Button } from "./button.tsx"
import { fieldClass } from "./input.tsx"
import { Popover, PopoverContent, PopoverTrigger } from "./popover.tsx"

const DAY_MS = 86_400_000

/** `YYYY-MM-DD` as a UTC midnight, so day arithmetic never meets a clock change. */
const parse = (value: string): Date | null => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  return match === null ? null : new Date(Date.UTC(+match[1]!, +match[2]! - 1, +match[3]!))
}
const format = (date: Date) => date.toISOString().slice(0, 10)
const addDays = (date: Date, days: number) => new Date(date.getTime() + days * DAY_MS)
/** The same day `months` later, or that month's last day when it is shorter. */
const addMonths = (date: Date, months: number) => {
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1))
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0))
  target.setUTCDate(Math.min(date.getUTCDate(), last.getUTCDate()))
  return target
}

/** Weeks start on Monday, as in the calendar's grid (`getUTCDay` numbering). */
const WEEK_START = 1

export interface DateFieldProps {
  /** `YYYY-MM-DD`, or `""` for none. */
  readonly value: string
  readonly onValueChange: (value: string) => void
  readonly id?: string
  readonly disabled?: boolean
  readonly placeholder?: string
  /** Offers Clear, which sets `""`: for dates that may be left empty. */
  readonly clearable?: boolean
  /** Earliest and latest days that can be picked, `YYYY-MM-DD`; `""` for no limit. */
  readonly min?: string
  readonly max?: string
  readonly className?: string
  readonly "aria-label"?: string
  readonly "aria-labelledby"?: string
  readonly "aria-describedby"?: string
  readonly "aria-invalid"?: boolean
  /**
   * Today as `YYYY-MM-DD` in the reader's time zone (their profile's); the browser's day when
   * not given.
   */
  readonly today?: string
}

/** Today in the browser's time zone, as `YYYY-MM-DD`. */
const browserToday = () => {
  const now = new Date()
  return format(new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())))
}

/**
 * A date picker in place of the browser's: a button with the date in the reader's language that
 * opens a month grid. In the grid the arrows move by day and week, Page Up and Page Down by
 * month, Home and End to the week's ends, Enter or Space picks, Escape closes.
 */
export function DateField({
  value,
  onValueChange,
  id,
  disabled,
  placeholder,
  clearable = false,
  min = "",
  max = "",
  className,
  today: readerToday,
  ...aria
}: DateFieldProps) {
  const { t, i18n } = useLingui()
  const locale = i18n.locale
  const [open, setOpen] = useState(false)
  const chosen = parse(value)
  const [ownToday] = useState(browserToday)
  const today = readerToday ?? ownToday
  const [focused, setFocused] = useState<Date>(() => chosen ?? parse(today)!)
  const grid = useRef<HTMLTableElement>(null)

  const label =
    chosen === null
      ? (placeholder ?? t`Choose a date`)
      : new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format(chosen)
  const monthStart = new Date(Date.UTC(focused.getUTCFullYear(), focused.getUTCMonth(), 1))
  const gridStart = addDays(monthStart, -((monthStart.getUTCDay() - WEEK_START + 7) % 7))
  const days = Array.from({ length: 42 }, (_, index) => addDays(gridStart, index))
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" })
  const weekdayLong = new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" })
  const dayName = new Intl.DateTimeFormat(locale, { dateStyle: "full", timeZone: "UTC" })
  const monthName = new Intl.DateTimeFormat(locale, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(monthStart)

  const moveTo = (next: Date) => {
    setFocused(next)
    // The cell exists once the month it is in has rendered.
    requestAnimationFrame(() =>
      grid.current?.querySelector<HTMLElement>(`[data-date="${format(next)}"]`)?.focus(),
    )
  }
  const pick = (date: Date) => {
    onValueChange(format(date))
    setOpen(false)
  }
  const onKeyDown = (event: KeyboardEvent) => {
    const column = (focused.getUTCDay() - WEEK_START + 7) % 7
    const step: Record<string, () => Date> = {
      ArrowLeft: () => addDays(focused, -1),
      ArrowRight: () => addDays(focused, 1),
      ArrowUp: () => addDays(focused, -7),
      ArrowDown: () => addDays(focused, 7),
      PageUp: () => addMonths(focused, event.shiftKey ? -12 : -1),
      PageDown: () => addMonths(focused, event.shiftKey ? 12 : 1),
      Home: () => addDays(focused, -column),
      End: () => addDays(focused, 6 - column),
    }
    const next = step[event.key]
    if (next === undefined) return
    event.preventDefault()
    moveTo(next())
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) setFocused(chosen ?? parse(today)!)
      }}
    >
      <PopoverTrigger
        id={id}
        disabled={disabled}
        {...aria}
        className={cn(
          fieldClass,
          "flex h-(--control-md) cursor-pointer items-center justify-between gap-2 pe-2 text-start whitespace-nowrap select-none data-popup-open:border-focus max-md:h-11",
          className,
        )}
      >
        <span className={cn("min-w-0 truncate", chosen === null && "text-fg-muted")}>{label}</span>
        <CalendarDays aria-hidden="true" className="size-4 shrink-0 text-fg-muted" />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-auto p-2"
        aria-label={t`Choose a date`}
        initialFocus={() =>
          grid.current?.querySelector<HTMLElement>('[tabindex="0"]') ?? grid.current ?? true
        }
      >
        <div className="mb-1 flex items-center justify-between gap-2">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t`Previous month`}
            onClick={() => setFocused(addMonths(focused, -1))}
          >
            <ChevronLeft aria-hidden="true" />
          </Button>
          <span aria-live="polite" className="text-sm font-medium capitalize">
            {monthName}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t`Next month`}
            onClick={() => setFocused(addMonths(focused, 1))}
          >
            <ChevronRight aria-hidden="true" />
          </Button>
        </div>
        <table ref={grid} aria-label={monthName} className="border-collapse">
          <thead>
            <tr>
              {days.slice(0, 7).map((day) => (
                <th
                  key={day.getUTCDay()}
                  scope="col"
                  abbr={weekdayLong.format(day)}
                  className="py-1 text-center text-xs font-normal text-fg-muted"
                >
                  {weekday.format(day)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {[0, 1, 2, 3, 4, 5].map((week) => (
              <tr key={week}>
                {days.slice(week * 7, week * 7 + 7).map((day) => {
                  const key = format(day)
                  const inMonth = day.getUTCMonth() === monthStart.getUTCMonth()
                  const isChosen = key === value
                  const blocked = (min !== "" && key < min) || (max !== "" && key > max)
                  return (
                    <td key={key} className="p-0">
                      <button
                        type="button"
                        data-date={key}
                        aria-pressed={isChosen}
                        onKeyDown={onKeyDown}
                        tabIndex={key === format(focused) ? 0 : -1}
                        aria-label={dayName.format(day)}
                        aria-current={key === today ? "date" : undefined}
                        // Still focusable, so the arrows can cross it.
                        aria-disabled={blocked || undefined}
                        onClick={() => {
                          if (!blocked) pick(day)
                        }}
                        onFocus={() => {
                          if (key !== format(focused)) setFocused(day)
                        }}
                        className={cn(
                          "flex size-8 items-center justify-center rounded-md text-sm tabular-nums hover:bg-tint max-md:size-11",
                          !inMonth && "text-fg-muted",
                          blocked && "cursor-not-allowed text-fg-muted line-through",
                          key === today && "font-semibold underline underline-offset-4",
                          isChosen && "bg-accent text-accent-fg hover:bg-accent/90",
                        )}
                      >
                        {day.getUTCDate()}
                      </button>
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
        {clearable && value !== "" && (
          <div className="mt-1 flex justify-end border-t border-hairline pt-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                onValueChange("")
                setOpen(false)
              }}
            >
              {t`Clear`}
            </Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
