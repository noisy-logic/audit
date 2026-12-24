import { cn } from "cn"
import type * as React from "react"

/** A table in a keyboard-scrollable container (axe scrollable-region-focusable). */
export function Table({ className, ...props }: React.ComponentProps<"table">) {
  return (
    <div
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the scroll region must be reachable
      tabIndex={0}
      className="relative w-full overflow-x-auto rounded-md focus-visible:outline-2 focus-visible:outline-focus"
    >
      <table className={cn("w-full caption-bottom text-base", className)} {...props} />
    </div>
  )
}

export function TableHeader({ className, ...props }: React.ComponentProps<"thead">) {
  return <thead className={cn("bg-elevated [&_tr]:border-b", className)} {...props} />
}

export function TableBody({ className, ...props }: React.ComponentProps<"tbody">) {
  return <tbody className={cn("[&_tr:last-child]:border-0", className)} {...props} />
}

export function TableRow({ className, ...props }: React.ComponentProps<"tr">) {
  return (
    <tr
      className={cn("border-b border-hairline hover:bg-tint/50 aria-selected:bg-tint", className)}
      {...props}
    />
  )
}

export function TableHead({ className, ...props }: React.ComponentProps<"th">) {
  return (
    <th
      className={cn(
        "h-9 px-3 text-start align-middle text-xs font-medium whitespace-nowrap text-fg-muted",
        className,
      )}
      {...props}
    />
  )
}

export function TableCell({ className, ...props }: React.ComponentProps<"td">) {
  return (
    <td className={cn("px-3 py-(--row-py) align-middle whitespace-nowrap", className)} {...props} />
  )
}
