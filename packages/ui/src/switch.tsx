import { Switch as SwitchPrimitive } from "@base-ui/react/switch"
import { cn } from "cn"

/**
 * An on/off switch. Name it like a checkbox (`id` goes to its hidden input); inside a form it
 * submits "on" under `name` while on.
 */
export function Switch({
  className,
  size = "default",
  ...props
}: Omit<SwitchPrimitive.Root.Props, "className"> & {
  readonly className?: string
  readonly size?: "sm" | "default"
}) {
  return (
    <SwitchPrimitive.Root
      data-size={size}
      className={cn(
        "peer group/switch relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border border-control bg-recessed p-px outline-none after:absolute after:-inset-x-3 after:-inset-y-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus data-checked:border-accent data-checked:bg-accent data-disabled:cursor-not-allowed data-disabled:opacity-50 data-[size=sm]:h-4 data-[size=sm]:w-7",
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb className="pointer-events-none block size-4 rounded-full bg-fg-muted shadow-xs transition-transform group-data-[size=sm]/switch:size-3 data-checked:translate-x-4 data-checked:bg-accent-fg group-data-[size=sm]/switch:data-checked:translate-x-3 rtl:data-checked:-translate-x-4 rtl:group-data-[size=sm]/switch:data-checked:-translate-x-3" />
    </SwitchPrimitive.Root>
  )
}
