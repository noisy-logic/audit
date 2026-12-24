import { Radio as RadioPrimitive } from "@base-ui/react/radio"
import { RadioGroup as RadioGroupPrimitive } from "@base-ui/react/radio-group"
import { cn } from "cn"
import type * as React from "react"

/**
 * One choice out of several, listed one per line (for a few short choices in a row, use
 * `SegmentedControl`). Arrow keys move the choice; the group is one tab stop.
 */
export function RadioGroup({
  className,
  value,
  onValueChange,
  ...props
}: Omit<RadioGroupPrimitive.Props, "className" | "value" | "defaultValue" | "onValueChange"> & {
  readonly className?: string
  readonly value: string
  readonly onValueChange: (value: string) => void
}) {
  return (
    <RadioGroupPrimitive
      value={value}
      onValueChange={(next) => onValueChange(next as string)}
      className={cn("flex flex-col gap-2", className)}
      {...props}
    />
  )
}

/** A choice of a `RadioGroup`, with its label beside it. */
export function Radio({
  className,
  children,
  ...props
}: Omit<RadioPrimitive.Root.Props, "className" | "children"> & {
  readonly className?: string
  readonly children: React.ReactNode
}) {
  return (
    // oxlint-disable-next-line jsx-a11y/label-has-associated-control -- the radio is inside
    <label
      className={cn(
        "flex w-fit cursor-pointer items-center gap-2 text-base max-md:min-h-11",
        className,
      )}
    >
      <RadioPrimitive.Root
        className="flex size-4 shrink-0 items-center justify-center rounded-full border border-control bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus data-checked:border-accent data-disabled:cursor-not-allowed data-disabled:opacity-50"
        {...props}
      >
        {/* A border, not a fill, so the dot stays in forced colours. */}
        <RadioPrimitive.Indicator className="size-2 rounded-full border-4 border-accent" />
      </RadioPrimitive.Root>
      {children}
    </label>
  )
}
