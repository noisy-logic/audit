import CalendarDays from "lucide-solid/icons/calendar-days"
import ChevronLeft from "lucide-solid/icons/chevron-left"
import ChevronRight from "lucide-solid/icons/chevron-right"
import Clock from "lucide-solid/icons/clock"
import { todayIso } from "./today.ts"
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  Show,
  type JSX,
} from "solid-js"
import { FieldError, FieldHelp, FieldLabel, Input } from "./field.tsx"
import { Popover } from "./popover.tsx"
import { cx, iconButton, row } from "./recipes.ts"
import { useStrings } from "./strings.tsx"

const pad = (value: number) => String(value).padStart(2, "0")

/**
 * Reads a typed time: "14:37", "1437", "9", "930", "2:37pm", "2.37 p.m.". Every minute is valid;
 * nothing snaps to a grid. Returns "HH:MM" or null.
 */
export const parseTime = (text: string): string | null => {
  const match = /^\s*(\d{1,2})(?:[:.h]?(\d{2}))?\s*([ap])?\.?\s*m?\.?\s*$/i.exec(text)
  if (match === null) return null
  let hours = Number(match[1])
  const minutes = match[2] === undefined ? 0 : Number(match[2])
  const meridiem = match[3]?.toLowerCase()
  if (meridiem !== undefined) {
    if (hours < 1 || hours > 12) return null
    hours = (hours % 12) + (meridiem === "p" ? 12 : 0)
  }
  if (hours > 23 || minutes > 59) return null
  return `${pad(hours)}:${pad(minutes)}`
}

/** Lower case, without accents or repeated spaces, so "Mañana" and "manana" read the same. */
const fold = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\.$/, "")

/** The reader's language first, English always understood too. */
const tagsOf = (locale?: string) => (locale === undefined ? ["en"] : [locale, "en"])

/** The month (1–12) a word names in `locale` or English, long or short ("Jan", "janeiro"). */
const monthOf = (word: string, locale?: string): number | undefined => {
  const wanted = fold(word)
  for (const tag of tagsOf(locale)) {
    for (const style of ["long", "short"] as const) {
      const format = new Intl.DateTimeFormat(tag, { month: style, timeZone: "UTC" })
      for (let month = 0; month < 12; month++) {
        const name = fold(format.format(new Date(Date.UTC(2000, month, 1))))
        if (name === wanted || (wanted.length >= 3 && name.startsWith(wanted))) return month + 1
      }
    }
  }
  return undefined
}

const isoOf = (date: Date) =>
  `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`
const dateOf = (iso: string) => new Date(`${iso}T00:00:00Z`)
const shift = (iso: string, days: number) => {
  const date = dateOf(iso)
  date.setUTCDate(date.getUTCDate() + days)
  return isoOf(date)
}
/** The same day `months` later, or that month's last day when it has no such day. */
const shiftMonths = (iso: string, months: number) => {
  const date = dateOf(iso)
  const day = date.getUTCDate()
  date.setUTCDate(1)
  date.setUTCMonth(date.getUTCMonth() + months)
  const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate()
  date.setUTCDate(Math.min(day, last))
  return isoOf(date)
}

/** The ISO date, or null when the day does not exist in that month and year. */
const validIso = (year: number, month: number, day: number): string | null => {
  const date = new Date(Date.UTC(year, month - 1, day))
  date.setUTCFullYear(year)
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
    ? isoOf(date)
    : null
}

/** A day and month without a year mean the next time they come: today or later (29 February waits for a leap year). */
const nextOccurrence = (month: number, day: number, today: string): string | null => {
  const year = Number(today.slice(0, 4))
  for (let offset = 0; offset <= 8; offset++) {
    const iso = validIso(year + offset, month, day)
    if (iso !== null && iso >= today) return iso
  }
  return null
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** The short "in" before a count of days or weeks, in the app's languages. */
const SHORT_LEADS = ["in ", "en ", "em "]

/**
 * Words around a weekday that change nothing: it already means the next one after today ("next
 * friday", "this fri", "el próximo viernes", "viernes que viene", "na próxima sexta").
 */
const weekdayWords =
  /^(?:(?:on|next|this|el|la|este|esta|proximo|proxima|na|no|nesta|neste)\s+)*|\s+(?:que viene|que vem|proximo|proxima)$/g

/**
 * A day named relative to today in `locale` or English: "today", "tomorrow", "yesterday",
 * "pasado mañana", "in 3 days", "em 2 semanas", "en 3 días", "next month", "next week" (its
 * Monday: weeks start on Monday, as the calendar's do), or a weekday ("friday", "next friday",
 * "sexta"), which means the next one after today.
 */
const parseRelativeDay = (text: string, locale: string | undefined, today: string) => {
  const wanted = fold(text)
  if (wanted === "") return null
  const weekday = wanted.replace(weekdayWords, "")
  for (const tag of tagsOf(locale)) {
    const named = new Intl.RelativeTimeFormat(tag, { numeric: "auto" })
    for (let days = -1; days <= 2; days++) {
      if (fold(named.format(days, "day")) === wanted) return shift(today, days)
    }
    if (fold(named.format(1, "week")) === wanted) {
      return shift(today, (8 - dateOf(today).getUTCDay()) % 7 || 7)
    }
    if (fold(named.format(1, "month")) === wanted) return shiftMonths(today, 1)
    const counted = new Intl.RelativeTimeFormat(tag, { numeric: "always" })
    for (const [unit, size] of [
      ["day", 1],
      ["week", 7],
    ] as const) {
      for (const count of [1, 37]) {
        const [before = "", after = ""] = fold(counted.format(count, unit)).split(String(count))
        // People say "en 3 días" where the language writes "dentro de 3 días".
        const lead = [before, ...SHORT_LEADS].map(escapeRegExp).join("|")
        const match = new RegExp(`^(?:${lead})(\\d{1,3})${escapeRegExp(after)}$`).exec(wanted)
        if (match !== null) return shift(today, Number(match[1]) * size)
      }
    }
    if (weekday.length >= 3) {
      for (const style of ["long", "short"] as const) {
        const format = new Intl.DateTimeFormat(tag, { weekday: style, timeZone: "UTC" })
        for (let days = 1; days <= 7; days++) {
          const name = fold(format.format(dateOf(shift(today, days))))
          if (name === weekday || name.startsWith(weekday)) return shift(today, days)
        }
      }
    }
  }
  return null
}

/** A year as typed: two digits are this century's ("27" is 2027). */
const fullYear = (typed: string) => Number(typed) + (typed.length <= 2 ? 2000 : 0)

/** A day written with its month's name ("30 January", "Jan 30, 2027", "3 mar 25", "30 de jan."). */
const parseNamedDate = (text: string, locale: string | undefined, today: string) => {
  const match =
    /^(\d{1,2})\.?\s+(?:de\s+)?([\p{L}.]+)\.?(?:,?\s+(?:de\s+)?(\d{4}|\d{2}))?$/u.exec(text) ??
    /^([\p{L}.]+)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}|\d{2}))?$/u.exec(text)
  if (match === null) return null
  const [day, word] = /^\d/.test(match[1] ?? "") ? [match[1], match[2]] : [match[2], match[1]]
  const month = monthOf(word ?? "", locale)
  if (month === undefined) return null
  return match[3] === undefined
    ? nextOccurrence(month, Number(day), today)
    : validIso(fullYear(match[3]), month, Number(day))
}

/** The order the locale writes day, month and year in numbers ("en-US": month, day, year). */
const numericOrder = (locale?: string) =>
  new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone: "UTC",
  })
    .formatToParts(Date.UTC(2000, 0, 2))
    .filter((part) => part.type !== "literal")
    .map((part) => part.type)

/**
 * The locale typed numbers follow: the reader's own variant of the language the app speaks, as the
 * browser lists it ("en-GB" for English), so a British reader types the day first. A browser in
 * another language does not decide: the app in Spanish shows "28 dic" and reads "5/1" as 5
 * January, whatever order an "en-US" browser would use.
 */
export const readerLocale = (app?: string, own?: ReadonlyArray<string>): string | undefined => {
  const listed =
    own ?? (typeof navigator === "undefined" ? [] : (navigator.languages ?? [navigator.language]))
  if (app === undefined) return listed[0]
  const language = new Intl.Locale(app).language
  return listed.find((tag) => new Intl.Locale(tag).language === language) ?? app
}

/**
 * Reads a typed date. Understood: ISO "2026-03-14"; numbers in the order of `numbers` (the
 * locale's own by default), the year optional ("14/03", "3/14/27"), where a part over 12 can only
 * be the day ("30/01/2027" anywhere); the month by its name ("30 January", "Jan 30", "3 mar 25",
 * "30 de jan."); and days named from today ("tomorrow", "mañana", "next friday", "in 3 days"), in
 * `locale` or English. Without a year, the next time that day comes is meant. `today` is an ISO
 * date, the reader's today by default.
 */
export const parseDate = (
  text: string,
  locale?: string,
  today: string = todayIso(),
  numbers: string | undefined = locale,
): string | null => {
  const trimmed = text.trim()
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(trimmed)
  if (iso) return validIso(Number(iso[1]), Number(iso[2]), Number(iso[3]))
  const parts = /^(\d{1,4})[./ -](\d{1,2})(?:[./ -](\d{1,4}))?\.?$/.exec(trimmed)
  if (parts === null) {
    return parseNamedDate(trimmed, locale, today) ?? parseRelativeDay(trimmed, locale, today)
  }
  // Four digits first are a year, whatever the locale: "2027.01.30".
  const order =
    (parts[1]?.length ?? 0) > 2 ? (["year", "month", "day"] as const) : numericOrder(numbers)
  const values: Record<string, number> =
    parts[3] === undefined
      ? // Day and month only, in the order the locale writes them.
        Object.fromEntries(
          order
            .filter((type) => type !== "year")
            .map((type, index) => [type, Number(parts[index + 1])]),
        )
      : Object.fromEntries(order.map((type, index) => [type, Number(parts[index + 1])]))
  // A month over 12 is a day written first, or last: "30/01" in a month-first locale.
  let { day = Number.NaN, month = Number.NaN } = values
  if (month > 12 && day <= 12) [day, month] = [month, day]
  if (parts[3] === undefined) return nextOccurrence(month, day, today)
  const year = values.year ?? Number.NaN
  return validIso(year < 100 ? year + 2000 : year, month, day)
}

/** A date the reader would type, in the locale's numbers: today's, so it is never a stale one. */
export const dateExample = (locale?: string, today: string = todayIso()) =>
  new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "numeric",
    day: "numeric",
    timeZone: "UTC",
  }).format(dateOf(today))

type TextFieldBase = {
  label: JSX.Element
  help?: JSX.Element
  /** An error from outside (a range that ends before it starts). */
  error?: JSX.Element
  disabled?: boolean
  /** Shown and focusable, but not changeable. */
  readOnly?: boolean
  class?: string
}

export type TimeFieldProps = TextFieldBase & {
  /** "HH:MM", or empty. */
  value: string
  onChange: (value: string) => void
}

/** A time typed in any form; ↑/↓ change it by a minute, Shift+↑/↓ by 15. Shown as HH:MM. */
export const TimeField = (props: TimeFieldProps) => {
  const strings = useStrings()
  const id = createUniqueId()
  const [text, setText] = createSignal(props.value)
  const [invalid, setInvalid] = createSignal(false)
  createEffect(() => setText(props.value))
  const commit = () => {
    if (text().trim() === "") {
      setInvalid(false)
      props.onChange("")
      return
    }
    const parsed = parseTime(text())
    setInvalid(parsed === null)
    if (parsed !== null) {
      setText(parsed)
      props.onChange(parsed)
    }
  }
  const step = (minutes: number) => {
    const [hours, mins] = (parseTime(text()) ?? "00:00").split(":").map(Number) as [number, number]
    const total = (((hours * 60 + mins + minutes) % 1440) + 1440) % 1440
    const next = `${pad(Math.floor(total / 60))}:${pad(total % 60)}`
    setText(next)
    setInvalid(false)
    props.onChange(next)
  }
  const error = () => props.error ?? (invalid() ? strings.invalidTime : undefined)
  return (
    <div class={cx("flex min-w-0 flex-col gap-1.5", props.class)}>
      <FieldLabel for={id}>{props.label}</FieldLabel>
      <Input
        id={id}
        icon={Clock}
        inputMode="text"
        autocomplete="off"
        placeholder="--:--"
        value={text()}
        disabled={props.disabled}
        readOnly={props.readOnly}
        invalid={error() !== undefined}
        aria-describedby={error() ? `${id}-error` : props.help ? `${id}-help` : undefined}
        onInput={(event) => setText(event.currentTarget.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            // Each Enter is a new attempt: a refusal is a new alert, said again in the same words.
            setInvalid(false)
            commit()
          } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault()
            step((event.key === "ArrowUp" ? 1 : -1) * (event.shiftKey ? 15 : 1))
          }
        }}
        class="w-32"
      />
      <Show
        when={error()}
        fallback={
          <Show when={props.help}>
            <FieldHelp id={`${id}-help`}>{props.help}</FieldHelp>
          </Show>
        }
      >
        <FieldError id={`${id}-error`}>{error()}</FieldError>
      </Show>
    </div>
  )
}

export type CalendarProps = {
  /** ISO date, or empty. */
  value: string
  onSelect: (value: string) => void
  locale?: string
  /** First day of the week, 0 = Sunday. */
  weekStart?: 0 | 1
}

/**
 * A month grid (WAI-ARIA date picker dialog): arrows move a day or a week, Page Up/Down a month,
 * Home/End to the week's ends, Enter or Space picks.
 */
export const Calendar = (props: CalendarProps) => {
  const strings = useStrings()
  const [active, setActive] = createSignal(props.value || todayIso())
  const cells = new Map<string, HTMLButtonElement>()
  const month = createMemo(() => active().slice(0, 7))
  const weekStart = () => props.weekStart ?? 1
  const days = createMemo(() => {
    const first = dateOf(`${month()}-01`)
    const offset = (first.getUTCDay() - weekStart() + 7) % 7
    const start = shift(`${month()}-01`, -offset)
    return Array.from({ length: 42 }, (_, index) => shift(start, index))
  })
  const weeks = createMemo(() =>
    Array.from({ length: 6 }, (_, week) => days().slice(week * 7, week * 7 + 7)),
  )
  const title = () =>
    new Intl.DateTimeFormat(props.locale, {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    }).format(dateOf(`${month()}-01`))
  const weekdays = () =>
    days()
      .slice(0, 7)
      .map((iso) => ({
        short: new Intl.DateTimeFormat(props.locale, { weekday: "narrow", timeZone: "UTC" }).format(
          dateOf(iso),
        ),
        long: new Intl.DateTimeFormat(props.locale, { weekday: "long", timeZone: "UTC" }).format(
          dateOf(iso),
        ),
      }))
  const label = (iso: string) =>
    new Intl.DateTimeFormat(props.locale, { dateStyle: "full", timeZone: "UTC" }).format(
      dateOf(iso),
    )
  const addMonths = (iso: string, count: number) => {
    const date = dateOf(iso)
    const day = date.getUTCDate()
    date.setUTCDate(1)
    date.setUTCMonth(date.getUTCMonth() + count)
    const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate()
    date.setUTCDate(Math.min(day, last))
    return isoOf(date)
  }
  const go = (iso: string) => {
    setActive(iso)
    queueMicrotask(() => cells.get(iso)?.focus())
  }
  let root: HTMLDivElement | undefined
  let previousButton: HTMLButtonElement | undefined
  let nextButton: HTMLButtonElement | undefined
  /** In a popover (a picker) it is the popover's content: focus starts on the day, Tab stays. */
  const popover = () => root?.closest("[role=dialog]") ?? null
  return (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- Tab between its own buttons, which take the keys
    <div
      ref={(element) => (root = element)}
      class="w-64 pointer-coarse:w-auto"
      onFocusIn={(event) => {
        // The popover opening focuses its first control (Previous month): the chosen day instead.
        const from = event.relatedTarget
        if (popover() === null || (from instanceof Node && root?.contains(from) === true)) return
        const day = cells.get(active())
        if (day !== undefined && event.target !== day) day.focus()
      }}
      // Its own listener, not the document's: the popover around it may stop keys on their way.
      on:keydown={(event: KeyboardEvent) => {
        if (event.key !== "Tab" || popover() === null) return
        // The picker's three stops in a ring; Escape closes it and focus returns to its opener.
        const stops = [previousButton, nextButton, cells.get(active())].filter(
          (stop): stop is HTMLButtonElement => stop !== undefined,
        )
        const at = stops.indexOf(document.activeElement as HTMLButtonElement)
        if (at === -1) return
        event.preventDefault()
        stops[(at + (event.shiftKey ? stops.length - 1 : 1)) % stops.length]?.focus()
      }}
    >
      <div class="mb-2 flex items-center justify-between">
        <button
          ref={(element) => (previousButton = element)}
          type="button"
          class={iconButton("ghost", "sm")}
          aria-label={strings.previousMonth}
          onClick={() => setActive(addMonths(active(), -1))}
        >
          <ChevronLeft size={14} aria-hidden="true" />
        </button>
        <p class="text-base font-medium text-fg-strong" aria-live="polite">
          {title()}
        </p>
        <button
          ref={(element) => (nextButton = element)}
          type="button"
          class={iconButton("ghost", "sm")}
          aria-label={strings.nextMonth}
          onClick={() => setActive(addMonths(active(), 1))}
        >
          <ChevronRight size={14} aria-hidden="true" />
        </button>
      </div>
      {/* The APG date picker: a grid of day buttons. */}
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-to-interactive-role */}
      <table role="grid" aria-label={title()} class="w-full border-collapse text-center">
        <thead>
          <tr>
            <For each={weekdays()}>
              {(day) => (
                // Screen readers name the column by its content, not by `abbr`: the whole name,
                // so the two T and the two S columns differ.
                <th scope="col" class="pb-1 text-xs font-medium text-fg-subtle">
                  <span aria-hidden="true">{day.short}</span>
                  <span class="sr-only">{day.long}</span>
                </th>
              )}
            </For>
          </tr>
        </thead>
        <tbody>
          <For each={weeks()}>
            {(week) => (
              <tr>
                <For each={week}>
                  {(iso) => (
                    <td class="p-0">
                      <button
                        ref={(element) => cells.set(iso, element)}
                        type="button"
                        tabIndex={iso === active() ? 0 : -1}
                        aria-label={label(iso)}
                        aria-pressed={iso === props.value}
                        aria-current={iso === todayIso() ? "date" : undefined}
                        class={cx(
                          "inline-flex size-9 items-center justify-center rounded-md text-base tabular-nums hover:bg-tint pointer-coarse:size-11",
                          // The chosen day's colours alone: `cx` does not merge, and the
                          // stylesheet's order would let `text-fg` win over `text-checked-fg`.
                          iso === props.value
                            ? "bg-checked font-medium text-checked-fg hover:bg-checked"
                            : cx(
                                iso.slice(0, 7) !== month() ? "text-fg-subtle" : "text-fg",
                                iso === todayIso() && "font-semibold text-link",
                              ),
                        )}
                        onClick={() => props.onSelect(iso)}
                        onKeyDown={(event) => {
                          const moves: Record<string, () => string> = {
                            ArrowLeft: () => shift(iso, -1),
                            ArrowRight: () => shift(iso, 1),
                            ArrowUp: () => shift(iso, -7),
                            ArrowDown: () => shift(iso, 7),
                            PageUp: () => addMonths(iso, -1),
                            PageDown: () => addMonths(iso, 1),
                            Home: () =>
                              shift(iso, -((dateOf(iso).getUTCDay() - weekStart() + 7) % 7)),
                            End: () =>
                              shift(iso, 6 - ((dateOf(iso).getUTCDay() - weekStart() + 7) % 7)),
                          }
                          const next = moves[event.key]
                          if (next === undefined) return
                          event.preventDefault()
                          go(next())
                        }}
                      >
                        {Number(iso.slice(8))}
                      </button>
                    </td>
                  )}
                </For>
              </tr>
            )}
          </For>
        </tbody>
      </table>
    </div>
  )
}

export type DateFieldProps = TextFieldBase & {
  /** ISO date, or empty. */
  value: string
  onChange: (value: string) => void
  locale?: string
  /** `row`: a property row, label beside a quiet value (see `row` in recipes). */
  size?: "base" | "row"
  /** How the date reads while the field is not being edited ("30 January"); ISO otherwise. */
  display?: (iso: string) => string
  placeholder?: string
  /**
   * Whether the typed text is a date (or empty), as soon as it changes: `false` the moment it is
   * not, `true` once it is again. A form refuses to submit while it is `false`.
   */
  onValidity?: (valid: boolean) => void
}

/** A date typed in any form `parseDate` reads ("tomorrow", "30/01", "Jan 30") or picked from a calendar. */
export const DateField = (props: DateFieldProps) => {
  const strings = useStrings()
  const id = createUniqueId()
  const [text, setText] = createSignal(props.value)
  const [invalid, setInvalid] = createSignal(false)
  const [open, setOpen] = createSignal(false)
  const [editing, setEditing] = createSignal(false)
  let valid = true
  const report = (next: boolean) => {
    if (next === valid) return
    valid = next
    props.onValidity?.(next)
  }
  // A value set from outside (another person, a reset) replaces whatever was typed.
  createEffect(() => {
    setText(props.value)
    report(true)
  })
  /**
   * Read in words while untouched; while edited, the saved date is in the reader's own numbers
   * ("12/31/2026"), the form the error's example asks for, and typed text stays as typed.
   */
  const shown = () => {
    if (invalid() || text() !== props.value || text() === "") return text()
    return !editing() && props.display !== undefined
      ? props.display(text())
      : dateExample(numbers(), text())
  }
  const commit = () => {
    if (text().trim() === "") {
      setInvalid(false)
      props.onChange("")
      return
    }
    const parsed = parse(text())
    setInvalid(parsed === null)
    if (parsed !== null) {
      setText(parsed)
      props.onChange(parsed)
    }
  }
  // Words in the app's language; numbers in the reader's variant of it, and the example too.
  const numbers = () => readerLocale(props.locale)
  const parse = (typed: string) => parseDate(typed, props.locale, undefined, numbers())
  // Text that is not a date leaves the saved one as it was: the message names it, as the field
  // no longer shows it.
  const error = () => {
    if (props.error !== undefined) return props.error
    if (!invalid()) return undefined
    const example = dateExample(numbers())
    return props.value === ""
      ? strings.invalidDate(example)
      : strings.invalidDateKept(props.display?.(props.value) ?? props.value, example)
  }
  return (
    <div
      class={cx(
        props.size === "row" ? cx(row.root, "flex-wrap") : "flex min-w-0 flex-col gap-1.5",
        props.class,
      )}
    >
      <Show when={props.size === "row"} fallback={<FieldLabel for={id}>{props.label}</FieldLabel>}>
        <label for={id} class={row.label}>
          {props.label}
        </label>
      </Show>
      <Input
        id={id}
        size={props.size === "row" ? "row" : "base"}
        autocomplete="off"
        placeholder={props.placeholder}
        value={shown()}
        disabled={props.disabled}
        readOnly={props.readOnly}
        invalid={error() !== undefined}
        aria-describedby={error() ? `${id}-error` : props.help ? `${id}-help` : undefined}
        onInput={(event) => {
          const typed = event.currentTarget.value
          setText(typed)
          report(typed.trim() === "" || parse(typed) !== null)
        }}
        onFocus={() => setEditing(true)}
        onBlur={() => {
          setEditing(false)
          commit()
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return
          // Each Enter is a new attempt: a refusal is a new alert, said again in the same words.
          setInvalid(false)
          commit()
        }}
        class={props.size === "row" ? "min-w-0 flex-1 pe-1" : "w-44 pe-1"}
        end={
          <Popover
            open={open()}
            onOpenChange={setOpen}
            placement="bottom-end"
            label={strings.openCalendar}
            class="pointer-coarse:p-1.5"
            trigger={(trigger) => (
              <button
                {...trigger}
                type="button"
                class={iconButton("ghost", "sm")}
                aria-label={strings.openCalendar}
                disabled={props.disabled}
              >
                <CalendarDays size={14} aria-hidden="true" />
              </button>
            )}
          >
            <Calendar
              value={props.value}
              locale={props.locale}
              onSelect={(iso) => {
                setInvalid(false)
                report(true)
                props.onChange(iso)
                setOpen(false)
              }}
            />
          </Popover>
        }
      />
      <Show when={error() ?? props.help}>
        {/* In a property row the message takes its own line, under the value, not beside it. */}
        <div class={props.size === "row" ? "-mt-2 basis-full ps-31" : "contents"}>
          <Show when={error()} fallback={<FieldHelp id={`${id}-help`}>{props.help}</FieldHelp>}>
            <FieldError id={`${id}-error`}>{error()}</FieldError>
          </Show>
        </div>
      </Show>
    </div>
  )
}

export type DateRangeFieldProps = {
  label: JSX.Element
  value: { start: string; end: string }
  onChange: (value: { start: string; end: string }) => void
  /** Shown when the end comes before the start. */
  orderError: string
  locale?: string
  class?: string
}

/** Two dates as one field, from and to; an end before the start is an error on the end. */
export const DateRangeField = (props: DateRangeFieldProps) => {
  const strings = useStrings()
  const reversed = () =>
    props.value.start !== "" && props.value.end !== "" && props.value.end < props.value.start
  return (
    <fieldset class={cx("flex min-w-0 flex-col gap-1.5", props.class)}>
      <legend class="mb-1.5 text-base font-medium text-fg">{props.label}</legend>
      <div class="flex flex-wrap items-start gap-3">
        <DateField
          label={<span class="text-sm font-normal text-fg-subtle">{strings.from}</span>}
          value={props.value.start}
          locale={props.locale}
          onChange={(start) => props.onChange({ ...props.value, start })}
        />
        <DateField
          label={<span class="text-sm font-normal text-fg-subtle">{strings.to}</span>}
          value={props.value.end}
          locale={props.locale}
          error={reversed() ? props.orderError : undefined}
          onChange={(end) => props.onChange({ ...props.value, end })}
        />
      </div>
    </fieldset>
  )
}
