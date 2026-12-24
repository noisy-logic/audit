import { cn } from "cn"
import type * as React from "react"

/** Classes shared by text fields (input, textarea, select trigger). */
export const fieldClass =
  "w-full min-w-0 rounded-lg border border-control bg-surface px-2.5 text-base text-fg outline-none placeholder:text-fg-muted focus-visible:border-focus focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-focus/30 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-danger"

export function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      className={cn(
        fieldClass,
        "h-(--control-md) py-1 file:me-2 file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-fg max-md:h-11",
        className,
      )}
      {...props}
    />
  )
}
