import { Radio } from "@base-ui/react/radio"
import { RadioGroup } from "@base-ui/react/radio-group"
import { cn } from "cn"

/**
 * One choice out of a few, shown as joined buttons. It is a radio group: arrow keys move the
 * choice, and each item is announced as a radio.
 */
export function SegmentedControl({
  className,
  size = "default",
  value,
  onValueChange,
  ...props
}: Omit<RadioGroup.Props, "className" | "value" | "defaultValue" | "onValueChange"> & {
  readonly className?: string
  readonly value: string
  readonly onValueChange: (value: string) => void
  readonly size?: "sm" | "default"
}) {
  return (
    <RadioGroup
      data-size={size}
      value={value}
      onValueChange={(next) => onValueChange(next as string)}
      className={cn(
        "group/segmented inline-flex w-fit items-center gap-0.5 rounded-lg border border-line bg-recessed p-0.5",
        className,
      )}
      {...props}
    />
  )
}

export function SegmentedControlItem({
  className,
  ...props
}: Omit<Radio.Root.Props, "className"> & { readonly className?: string }) {
  return (
    <Radio.Root
      className={cn(
        "inline-flex h-[calc(var(--control-md)-6px)] cursor-pointer items-center justify-center gap-1.5 rounded-md px-2.5 text-base font-medium whitespace-nowrap text-fg-muted outline-none select-none hover:text-fg focus-visible:outline-2 focus-visible:outline-focus data-checked:bg-surface data-checked:text-fg data-checked:shadow-xs data-checked:ring-1 data-checked:ring-line data-disabled:pointer-events-none data-disabled:opacity-50 group-data-[size=sm]/segmented:h-[calc(var(--control-sm)-6px)] group-data-[size=sm]/segmented:px-2 group-data-[size=sm]/segmented:text-sm max-md:min-h-10 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    />
  )
}
