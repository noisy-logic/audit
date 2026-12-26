import { cn } from "cn"
import type * as React from "react"

/**
 * A loading placeholder. Its tone is a translucent foreground, so it shows on every surface: the
 * recessed page as well as cards and panels.
 */
export function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div className={cn("rounded-md bg-fg/8 motion-safe:animate-pulse", className)} {...props} />
  )
}
