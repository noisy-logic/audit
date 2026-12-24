import { cn } from "cn"
import type * as React from "react"

/**
 * The surface every data table sits on: an optional toolbar above and a footer below (counts,
 * "Load more"). Put a `Table` inside.
 */
export function TableCard({
  toolbar,
  footer,
  className,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  readonly toolbar?: React.ReactNode
  readonly footer?: React.ReactNode
}) {
  return (
    <div
      className={cn("overflow-hidden rounded-lg bg-surface shadow-xs ring-1 ring-line", className)}
      {...props}
    >
      {toolbar !== undefined && (
        <div className="flex flex-wrap items-center gap-2 border-b border-hairline p-3">
          {toolbar}
        </div>
      )}
      {children}
      {footer !== undefined && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline px-3 py-2 text-sm text-fg-muted">
          {footer}
        </div>
      )}
    </div>
  )
}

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

/**
 * The last column, for a row's menu: it stays in view while the table scrolls sideways. Give the
 * header a `label` for screen readers.
 */
export function TableActionsHead({ label }: { readonly label: string }) {
  return (
    <TableHead className="sticky end-0 w-0 bg-elevated text-end">
      <span className="sr-only">{label}</span>
    </TableHead>
  )
}

export function TableActionsCell({ className, ...props }: React.ComponentProps<"td">) {
  return <TableCell className={cn("sticky end-0 w-0 bg-surface text-end", className)} {...props} />
}
