import { Progress as ProgressPrimitive } from "@base-ui/react/progress"
import { cn } from "cn"

/** A progress bar; `value` from 0 to 100, `null` while unknown. Needs an `aria-label`. */
export function Progress({
  className,
  ...props
}: Omit<ProgressPrimitive.Root.Props, "className"> & { readonly className?: string }) {
  return (
    <ProgressPrimitive.Root className={cn("w-full", className)} {...props}>
      <ProgressPrimitive.Track className="h-1.5 overflow-hidden rounded-full bg-recessed">
        <ProgressPrimitive.Indicator className="block h-full bg-accent transition-[width]" />
      </ProgressPrimitive.Track>
    </ProgressPrimitive.Root>
  )
}
