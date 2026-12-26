import { useLingui } from "@lingui/react/macro"
import { cn } from "cn"
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react"
import { toast } from "sonner"
import { fieldClass } from "./input.tsx"

/** Minutes between the suggested times. */
const STEP = 15

const pad = (n: number) => String(n).padStart(2, "0")

/**
 * `HH:MM` from what a person types: `10:50`, `10.50`, `10h50`, `1050`, `950`, `14`, `2:05 pm`,
 * `2p`. `null` when it is not a time.
 */
export const parseTime = (text: string): string | null => {
  const typed = text.trim().toLowerCase().replaceAll(/\s+/g, "")
  const match = /^(\d{1,2})(?:[:.h]?(\d{2}))?(a|am|p|pm|a\.m\.|p\.m\.)?$/.exec(typed)
  if (match === null) {
    // 3 or 4 digits with no separator, with the hour first: 950, 1050.
    const bare = /^(\d{1,2})(\d{2})(a|am|p|pm)?$/.exec(typed)
    if (bare === null) return null
    return clock(Number(bare[1]), Number(bare[2]), bare[3])
  }
  return clock(Number(match[1]), match[2] === undefined ? 0 : Number(match[2]), match[3])
}

const clock = (hour: number, minute: number, half: string | undefined): string | null => {
  if (minute > 59) return null
  if (half === undefined) return hour > 23 ? null : `${pad(hour)}:${pad(minute)}`
  if (hour < 1 || hour > 12) return null
  const pm = half.startsWith("p")
  return `${pad((hour % 12) + (pm ? 12 : 0))}:${pad(minute)}`
}

export interface TimeFieldProps {
  /** `HH:MM`, 24-hour. */
  readonly value: string
  readonly onValueChange: (value: string) => void
  readonly id?: string
  readonly disabled?: boolean
  readonly className?: string
  readonly "aria-label"?: string
  readonly "aria-labelledby"?: string
  readonly "aria-describedby"?: string | undefined
  /** Marks the field wrong for a reason of the form's (it is required); typos mark it anyway. */
  readonly "aria-invalid"?: boolean | undefined
}

/**
 * A time field in place of the browser's: type any time (`10:50`, `1050`, `2:05 pm`) or pick one
 * of the suggestions every 15 minutes, written the way the reader's language writes times
 * (`9:30 AM`, `09:30`). A combobox: the arrows move through the suggestions, Enter picks, Escape
 * closes; leaving the field keeps what was typed, or the last good time, with a notice, if it was
 * not a time.
 */
export function TimeField({
  value,
  onValueChange,
  id,
  disabled,
  className,
  "aria-invalid": invalidForForm,
  ...aria
}: TimeFieldProps) {
  const { t, i18n } = useLingui()
  const listId = useId()
  const listRef = useRef<HTMLDivElement>(null)
  // Opening the list shows the value's time at its top; the arrows then scroll only as needed.
  const activeAtTop = useRef(false)
  const shown = useMemo(
    () =>
      new Intl.DateTimeFormat(i18n.locale, { hour: "numeric", minute: "2-digit", timeZone: "UTC" }),
    [i18n.locale],
  )
  const label = (time: string) => shown.format(new Date(`1970-01-01T${time}:00Z`))
  const times = useMemo(
    () =>
      Array.from({ length: (24 * 60) / STEP }, (_, index) => {
        const minutes = index * STEP
        return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`
      }),
    [],
  )
  const [text, setText] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const typing = text !== null
  // While typing, the suggestions that start like the text; otherwise all, from the value on.
  const suggestions = typing
    ? times.filter((time) => label(time).toLowerCase().startsWith(text.trim().toLowerCase()))
    : times
  const shownText = text ?? (/^\d{2}:\d{2}$/.test(value) ? label(value) : value)
  const invalid = typing && text.trim() !== "" && parseTime(text) === null
  const nearest = Math.max(
    0,
    times.findIndex((time) => time >= value),
  )
  const activeIndex = active >= 0 ? Math.min(active, suggestions.length - 1) : -1
  const activeId = open && activeIndex >= 0 ? `${listId}-${activeIndex}` : undefined

  useEffect(() => {
    if (activeId === undefined) return
    const option = document.getElementById(activeId)
    // The list is the options' offset parent; scrolling it alone leaves the page where it is.
    if (activeAtTop.current && listRef.current !== null && option !== null) {
      listRef.current.scrollTop = option.offsetTop
    } else option?.scrollIntoView({ block: "nearest" })
    activeAtTop.current = false
  }, [activeId])
  // Typing filters the list: its first match is at the top.
  useEffect(() => {
    if (text !== null) listRef.current?.scrollTo({ top: 0 })
  }, [text])

  const commit = (time: string | null) => {
    if (time !== null && time !== value) onValueChange(time)
    setText(null)
    setOpen(false)
    setActive(-1)
  }
  const openList = () => {
    setOpen(true)
    if (typing) return
    activeAtTop.current = true
    setActive(nearest)
  }
  const leave = () => {
    if (!typing) return commit(null)
    const time = parseTime(text)
    if (time === null && text.trim() !== "") {
      const typed = text.trim()
      const kept = /^\d{2}:\d{2}$/.test(value) ? label(value) : value
      toast.error(t`“${typed}” is not a time; it stays ${kept}.`)
    }
    commit(time)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    switch (event.key) {
      case "ArrowDown":
      case "ArrowUp": {
        event.preventDefault()
        if (!open) {
          openList()
          return
        }
        const step = event.key === "ArrowDown" ? 1 : -1
        const from = activeIndex < 0 ? (step > 0 ? -1 : 0) : activeIndex
        setActive((from + step + suggestions.length) % Math.max(suggestions.length, 1))
        return
      }
      case "Enter": {
        // Enter sets the time; it never submits the form from here.
        event.preventDefault()
        const picked = open && activeIndex >= 0 ? suggestions[activeIndex] : undefined
        commit(picked ?? (typing ? parseTime(text) : null))
        return
      }
      case "Escape":
        if (!open && !typing) return
        event.preventDefault()
        event.stopPropagation()
        setText(null)
        setOpen(false)
        return
    }
  }

  return (
    <div className={cn("relative", className)}>
      <input
        id={id}
        type="text"
        role="combobox"
        inputMode="text"
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        aria-autocomplete="list"
        aria-expanded={open && suggestions.length > 0}
        aria-controls={listId}
        aria-activedescendant={activeId}
        aria-invalid={invalid || invalidForForm || undefined}
        {...aria}
        value={shownText}
        onChange={(event) => {
          setText(event.currentTarget.value)
          setOpen(true)
          setActive(-1)
        }}
        onFocus={(event) => event.currentTarget.select()}
        onClick={openList}
        onBlur={leave}
        onKeyDown={onKeyDown}
        className={cn(fieldClass, "h-(--control-md) max-md:h-11")}
      />
      <div
        ref={listRef}
        id={listId}
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- focus stays in the field, which a <select> cannot allow
        role="listbox"
        aria-label={aria["aria-label"]}
        hidden={!open || suggestions.length === 0}
        className="absolute inset-x-0 top-full z-50 mt-1 max-h-56 overflow-y-auto rounded-lg bg-surface p-1 shadow-lg ring-1 ring-line"
      >
        {suggestions.map((time, index) => (
          <div
            key={time}
            id={`${listId}-${index}`}
            // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- focus stays in the field, which a <select> cannot allow
            role="option"
            tabIndex={-1}
            aria-selected={index === activeIndex}
            data-highlighted={index === activeIndex ? "" : undefined}
            // On press, not click: the field keeps focus and does not commit its text first.
            onMouseDown={(event) => {
              event.preventDefault()
              commit(time)
            }}
            onMouseMove={() => setActive(index)}
            className="flex min-h-8 cursor-default items-center rounded-md px-2 text-base tabular-nums data-highlighted:bg-tint max-md:min-h-11"
          >
            {label(time)}
          </div>
        ))}
      </div>
    </div>
  )
}
