import { cn } from "cn"
import type * as React from "react"

export function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div className={cn("rounded-md bg-recessed motion-safe:animate-pulse", className)} {...props} />
  )
}
