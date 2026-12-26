import { useLingui } from "@lingui/react/macro"
import { checkForm, FieldError } from "@audit/ui/field.tsx"
import { Input } from "@audit/ui/input.tsx"
import { Label } from "@audit/ui/label.tsx"
import { useState, type ComponentProps, type ReactNode } from "react"

/**
 * Width scale for inputs and select triggers. Inputs stay fluid by default
 * (`full`); pick the smallest key that fits the content:
 * - `2xs` short keys and codes
 * - `xs` numbers, days and dates
 * - `sm` short names and selects with short values
 * - `md` names, emails and passwords
 * - `lg` notes and longer single-line text
 * - `full` search, editors and compose, only where content is open-ended
 */
export const fieldWidth = {
  "2xs": "w-24",
  xs: "w-32",
  sm: "w-full sm:max-w-64",
  md: "w-full sm:max-w-sm",
  lg: "w-full sm:max-w-md",
  full: "w-full",
} as const

export type FieldWidth = keyof typeof fieldWidth

/**
 * Label + input pair. The input's `name` doubles as its id. `error` shows under the field, marks
 * it invalid and is read out with it; the hint stays below the error.
 */
export function TextField({
  name,
  label,
  hint,
  error,
  width = "full",
  className,
  "aria-describedby": describedByProp,
  ...props
}: Omit<ComponentProps<typeof Input>, "name"> & {
  readonly name: string
  readonly label: string
  readonly hint?: ReactNode
  /** What is wrong with the value, e.g. "Enter an email address". Empty or undefined: valid. */
  readonly error?: string | undefined
  readonly width?: FieldWidth
}) {
  const invalid = error !== undefined && error !== ""
  const errorId = `${name}-error`
  const hintId = `${name}-hint`
  const describedBy =
    [invalid ? errorId : undefined, hint === undefined ? undefined : hintId, describedByProp]
      .filter((id) => id !== undefined)
      .join(" ") || undefined
  return (
    <div className="space-y-2">
      <Label htmlFor={name}>{label}</Label>
      <Input
        id={name}
        name={name}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        className={
          className === undefined ? fieldWidth[width] : `${fieldWidth[width]} ${className}`
        }
        {...props}
      />
      {invalid && (
        <p id={errorId} className="text-sm text-danger">
          {error}
        </p>
      )}
      {hint !== undefined && (
        <p id={hintId} className="text-xs text-fg-muted">
          {hint}
        </p>
      )}
    </div>
  )
}

/**
 * Our own validation for a form with `noValidate`: `check(form)` words what the browser's rules
 * refuse, shows it under each field through `errorFor(id)`, focuses the first wrong field and
 * says whether the form may be sent. `clear(id)` drops a field's error once it is edited;
 * `fail(id, message)` reports a check of our own (an end before the start) the same way, and
 * `invalid(id)` gives the control its `aria-invalid` and `aria-describedby`, and
 * `FormFieldError` shows the message under it.
 */
export interface FormCheck {
  /** Checks the form with the browser's rules; `true` when it may be sent. */
  readonly check: (form: HTMLFormElement) => boolean
  readonly clear: (id: string) => void
  readonly fail: (id: string, message: string) => void
  readonly invalid: (id: string) => {
    readonly "aria-invalid"?: true
    readonly "aria-describedby"?: string
  }
  readonly errorFor: (id: string) => string | undefined
}

export const useFormCheck = (): FormCheck => {
  const { t } = useLingui()
  const [errors, setErrors] = useState<ReadonlyMap<string, string>>(new Map())
  const check = (form: HTMLFormElement) => {
    const next = checkForm(form, (problem, { label, element }) => {
      switch (problem) {
        case "missing":
          return element instanceof HTMLSelectElement ||
            (element instanceof HTMLInputElement && element.type === "radio")
            ? t`Choose an option for “${label}”.`
            : t`Fill in “${label}”.`
        case "email":
          return t`Enter an email address, like name@example.com.`
        case "url":
          return t`Enter a web address that starts with https://.`
        case "short": {
          const min = (element as HTMLInputElement).minLength
          return t`Use at least ${min} characters.`
        }
        case "long": {
          const max = (element as HTMLInputElement).maxLength
          return t`Use at most ${max} characters.`
        }
        case "range": {
          const { min, max } = element as HTMLInputElement
          return min !== "" && max !== ""
            ? t`Enter a value from ${min} to ${max}.`
            : t`Enter a value in the allowed range.`
        }
        case "format":
          return element.title === "" ? t`Check the format of “${label}”.` : element.title
      }
    })
    setErrors(next)
    // Again once the errors are drawn: a click on a submit button outside the form (a dialog's
    // footer) can take focus back after the submit event.
    const first = next.keys().next().value
    if (first !== undefined) requestAnimationFrame(() => document.getElementById(first)?.focus())
    return next.size === 0
  }
  const clear = (id: string) => {
    if (!errors.has(id)) return
    const next = new Map(errors)
    next.delete(id)
    setErrors(next)
  }
  const fail = (id: string, message: string) => {
    setErrors(new Map([[id, message]]))
    requestAnimationFrame(() => document.getElementById(id)?.focus())
  }
  const invalid = (id: string) =>
    errors.has(id) ? { "aria-invalid": true as const, "aria-describedby": `${id}-error` } : {}
  return { check, clear, fail, invalid, errorFor: (id: string) => errors.get(id) }
}

/** The error under a field checked with `useFormCheck`, or nothing. */
export function FormFieldError({
  id,
  error,
}: {
  readonly id: string
  readonly error: string | undefined
}) {
  return error === undefined ? null : <FieldError id={`${id}-error`}>{error}</FieldError>
}

/** Reads a named string field from a submitted form. */
export const formValue = (form: HTMLFormElement, name: string): string => {
  const value = new FormData(form).get(name)
  return typeof value === "string" ? value : ""
}
