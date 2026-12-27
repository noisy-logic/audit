import { useLingui } from "@lingui/react/macro"
import { DateField } from "@audit/ui/date-field.tsx"
import { Input } from "@audit/ui/input.tsx"
import { Label } from "@audit/ui/label.tsx"
import { Select } from "@audit/ui/select.tsx"
import { ToggleGroup, ToggleGroupItem } from "@audit/ui/toggle-group.tsx"
import {
  WEEKDAYS,
  type RecurrenceEnd,
  type RecurrenceFreq,
  type RecurrenceState,
  type Weekday,
} from "@audit/web-core/calendar/calendar"
import { FormFieldError, type FormCheck } from "../form.tsx"

/** Weekday labels from a fixed UTC week (2024-01-01 is a Monday), in the UI locale. */
const weekdayName = (locale: string, index: number, style: "short" | "long") =>
  new Intl.DateTimeFormat(locale, { weekday: style, timeZone: "UTC" }).format(
    new Date(Date.UTC(2024, 0, 1 + index)),
  )

/** Repeat rule builder. Writes a `RecurrenceState`; the caller turns it into an RRULE on save. */
export function RecurrenceFields({
  id,
  value,
  locale,
  onChange,
  check,
  today,
}: {
  readonly id: string
  readonly value: RecurrenceState
  readonly locale: string
  readonly onChange: (next: RecurrenceState) => void
  /** The form's checks, so the rule's own fields show their errors. */
  readonly check: FormCheck
  /** Today in the reader's time zone, for the end date picker. */
  readonly today: string
}) {
  const { t } = useLingui()

  const freqLabel = (freq: RecurrenceFreq) => {
    switch (freq) {
      case "none":
        return t`Does not repeat`
      case "daily":
        return t`Daily`
      case "weekly":
        return t`Weekly`
      case "monthly":
        return t`Monthly`
      case "yearly":
        return t`Yearly`
      case "custom":
        return t`Custom rule`
    }
  }

  const endLabel = (end: RecurrenceEnd) => {
    switch (end) {
      case "never":
        return t`Never ends`
      case "until":
        return t`Ends on date`
      case "count":
        return t`Ends after occurrences`
    }
  }

  const toggleDay = (values: ReadonlyArray<string>) => {
    const weekdays = WEEKDAYS.filter((day) => values.includes(day))
    onChange({ ...value, weekdays })
  }

  return (
    <div className="grid gap-3">
      <div className="space-y-2">
        <Label htmlFor={`${id}-freq`}>
          <span>{t`Repeat`}</span>
        </Label>
        <Select
          value={value.freq}
          onValueChange={(next) => onChange({ ...value, freq: next as RecurrenceFreq })}
          id={`${id}-freq`}
          className="w-full"
          options={(["none", "daily", "weekly", "monthly", "yearly", "custom"] as const).map(
            (freq) => ({ value: freq, label: freqLabel(freq) }),
          )}
        />
      </div>

      {value.freq === "weekly" && (
        <div className="space-y-2">
          <Label>
            <span>{t`On`}</span>
          </Label>
          <ToggleGroup
            value={[...value.weekdays]}
            onValueChange={toggleDay}
            aria-label={t`Days of the week`}
          >
            {WEEKDAYS.map((day: Weekday, index) => (
              <ToggleGroupItem
                key={day}
                value={day}
                aria-label={weekdayName(locale, index, "long")}
              >
                {weekdayName(locale, index, "short")}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
      )}

      {value.freq !== "none" && value.freq !== "custom" && (
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor={`${id}-end`}>
              <span>{t`Ends`}</span>
            </Label>
            <Select
              value={value.end}
              onValueChange={(next) => onChange({ ...value, end: next as RecurrenceEnd })}
              id={`${id}-end`}
              className="w-full"
              options={(["never", "until", "count"] as const).map((end) => ({
                value: end,
                label: endLabel(end),
              }))}
            />
          </div>
          {value.end === "until" && (
            <div className="space-y-2">
              <Label htmlFor={`${id}-until`}>
                <span>{t`End date`}</span>
              </Label>
              <DateField
                id={`${id}-until`}
                today={today}
                value={value.until}
                className="w-full"
                {...check.invalid(`${id}-until`)}
                onValueChange={(until) => {
                  check.clear(`${id}-until`)
                  onChange({ ...value, until })
                }}
              />
              <FormFieldError id={`${id}-until`} error={check.errorFor(`${id}-until`)} />
            </div>
          )}
          {value.end === "count" && (
            <div className="space-y-2">
              <Label htmlFor={`${id}-count`}>
                <span>{t`Number of occurrences`}</span>
              </Label>
              <Input
                id={`${id}-count`}
                type="number"
                min={1}
                max={1000}
                required
                value={value.count}
                {...check.invalid(`${id}-count`)}
                onChange={(event) => {
                  check.clear(`${id}-count`)
                  onChange({ ...value, count: Number(event.currentTarget.value) })
                }}
              />
              <FormFieldError id={`${id}-count`} error={check.errorFor(`${id}-count`)} />
            </div>
          )}
        </div>
      )}

      {value.freq === "custom" && (
        <div className="space-y-2">
          <Label htmlFor={`${id}-custom`}>
            <span>{t`Recurrence rule (RFC 5545)`}</span>
          </Label>
          <Input
            id={`${id}-custom`}
            required
            value={value.custom}
            placeholder="FREQ=WEEKLY;BYDAY=MO,WE"
            {...check.invalid(`${id}-custom`)}
            onChange={(event) => {
              check.clear(`${id}-custom`)
              onChange({ ...value, custom: event.currentTarget.value })
            }}
          />
          <FormFieldError id={`${id}-custom`} error={check.errorFor(`${id}-custom`)} />
        </div>
      )}
    </div>
  )
}
