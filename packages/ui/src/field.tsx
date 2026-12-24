import { cn } from "cn"
import type * as React from "react"
import { Label } from "./label.tsx"

export function FieldGroup({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("flex w-full flex-col gap-5", className)} {...props} />
}

/**
 * A label, its control and a description. `orientation="responsive"` puts the label beside the
 * control from 768 px up.
 */
export function Field({
  className,
  orientation = "vertical",
  ...props
}: React.ComponentProps<"div"> & { orientation?: "vertical" | "responsive" }) {
  return (
    <div
      data-orientation={orientation}
      className={cn(
        "flex w-full flex-col gap-2",
        orientation === "responsive" && "md:flex-row md:items-center",
        className,
      )}
      {...props}
    />
  )
}

export function FieldContent({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("flex flex-1 flex-col gap-1", className)} {...props} />
}

export function FieldLabel({ className, ...props }: React.ComponentProps<typeof Label>) {
  return <Label className={cn("w-fit leading-snug", className)} {...props} />
}

export function FieldDescription({ className, ...props }: React.ComponentProps<"p">) {
  return <p className={cn("text-sm leading-normal text-fg-muted", className)} {...props} />
}

/** Why a field's value is refused, from the browser's own checks (`required`, `type`, `min`…). */
export type FieldProblem = "missing" | "email" | "url" | "short" | "long" | "range" | "format"

type Checked = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement

const problemOf = (element: Checked): FieldProblem | null => {
  const validity = element.validity
  if (validity.valid) return null
  if (validity.valueMissing) return "missing"
  if (validity.typeMismatch) return element.type === "email" ? "email" : "url"
  if (validity.tooShort) return "short"
  if (validity.tooLong) return "long"
  if (validity.rangeUnderflow || validity.rangeOverflow || validity.stepMismatch) return "range"
  return "format"
}

/**
 * Checks a form with the browser's rules but our own wording and display (the form has
 * `noValidate`): returns each refused field's message by id, in form order, and focuses the
 * first. `describe` words the message; the field's label is there for it to name the field.
 */
export const checkForm = (
  form: HTMLFormElement,
  describe: (
    problem: FieldProblem,
    field: { readonly label: string; readonly element: Checked },
  ) => string,
): ReadonlyMap<string, string> => {
  const errors = new Map<string, string>()
  let first: Checked | undefined
  for (const element of form.elements) {
    if (
      !(
        element instanceof HTMLInputElement ||
        element instanceof HTMLSelectElement ||
        element instanceof HTMLTextAreaElement
      ) ||
      element.id === "" ||
      element.disabled
    ) {
      continue
    }
    // Base UI keeps a hidden input beside its controls; check the visible one only.
    if (element instanceof HTMLInputElement && element.type === "hidden") continue
    const problem = problemOf(element)
    if (problem === null) continue
    const label =
      element.labels?.[0]?.textContent?.trim() ?? element.getAttribute("aria-label") ?? ""
    errors.set(element.id, describe(problem, { label, element }))
    first ??= element
  }
  first?.focus()
  return errors
}

/** A field's error, read with it through `aria-describedby={id}` on the control. */
export function FieldError({ className, ...props }: React.ComponentProps<"p">) {
  return <p className={cn("text-sm text-danger", className)} {...props} />
}
