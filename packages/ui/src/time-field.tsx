import { useLingui } from "@lingui/react/macro"
import { Select } from "./select.tsx"

/** Minutes between the offered times. */
const STEP = 15

export interface TimeFieldProps {
  /** `HH:MM`, 24-hour. */
  readonly value: string
  readonly onValueChange: (value: string) => void
  readonly id?: string
  readonly disabled?: boolean
  readonly className?: string
  readonly "aria-label"?: string
  readonly "aria-labelledby"?: string
}

const pad = (n: number) => String(n).padStart(2, "0")

/**
 * A time picker in place of the browser's: the day's times every 15 minutes, written as the
 * reader's language writes them (`9:30 AM`, `09:30`), in a list that opens at the chosen time and
 * finds a time by typing. A value off the 15-minute steps is kept and listed in its place.
 */
export function TimeField({ value, onValueChange, ...props }: TimeFieldProps) {
  const { i18n } = useLingui()
  const shown = new Intl.DateTimeFormat(i18n.locale, {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  })
  const times = Array.from({ length: (24 * 60) / STEP }, (_, index) => {
    const minutes = index * STEP
    return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`
  })
  if (/^\d{2}:\d{2}$/.test(value) && !times.includes(value)) {
    times.push(value)
    times.sort()
  }
  return (
    <Select
      value={value}
      onValueChange={onValueChange}
      options={times.map((time) => ({
        value: time,
        label: shown.format(new Date(`1970-01-01T${time}:00Z`)),
      }))}
      {...props}
    />
  )
}
