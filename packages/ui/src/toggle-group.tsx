import { Toggle } from "@base-ui/react/toggle"
import { ToggleGroup as ToggleGroupPrimitive } from "@base-ui/react/toggle-group"
import { cn } from "cn"
import { buttonVariants } from "./button.tsx"

/** Several independent on/off buttons, e.g. days of the week. Each item reports `aria-pressed`. */
export function ToggleGroup({
  className,
  value,
  onValueChange,
  ...props
}: Omit<ToggleGroupPrimitive.Props, "className" | "value" | "onValueChange" | "multiple"> & {
  readonly className?: string
  readonly value: ReadonlyArray<string>
  readonly onValueChange: (value: string[]) => void
}) {
  return (
    <ToggleGroupPrimitive
      multiple
      value={value as string[]}
      onValueChange={(next) => onValueChange(next as string[])}
      className={cn("inline-flex flex-wrap items-center gap-1", className)}
      {...props}
    />
  )
}

export function ToggleGroupItem({
  className,
  ...props
}: Omit<Toggle.Props, "className"> & { readonly className?: string }) {
  return (
    <Toggle
      className={cn(
        buttonVariants({ variant: "outline", size: "sm" }),
        "min-w-(--control-sm) data-pressed:border-accent data-pressed:bg-accent/10 data-pressed:text-fg",
        className,
      )}
      {...props}
    />
  )
}
