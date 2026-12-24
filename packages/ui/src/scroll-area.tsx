import { cn } from "cn"
import type * as React from "react"

/** A scroll container that keyboard users can reach (axe scrollable-region-focusable). */
export function ScrollArea({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the scroll region must be reachable
      tabIndex={0}
      className={cn(
        "overflow-y-auto overscroll-contain [scrollbar-width:thin] focus-visible:outline-2 focus-visible:outline-focus",
        className,
      )}
      {...props}
    />
  )
}
