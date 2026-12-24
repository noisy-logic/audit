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

/**
 * Below 640 px a stacked table drops its header row and shows each row as a block: cells one under
 * the other, the actions cell pinned to the row's top end. Give cells a `label` so their column
 * name is still read out; hide minor cells with `max-sm:hidden`. A cell whose classes contain
 * "hidden" keeps its own `display`, so those classes win over the stacked layout.
 */
const stackedClass = [
  "max-sm:block max-sm:[&>thead]:hidden max-sm:[&>tbody]:block",
  "max-sm:[&_tr]:relative max-sm:[&_tr]:flex max-sm:[&_tr]:flex-col max-sm:[&_tr]:gap-1 max-sm:[&_tr]:px-3 max-sm:[&_tr]:py-3",
  "max-sm:[&_tr:has(>[data-slot=table-actions])]:pe-14",
  // Cells hidden by the caller (`max-sm:hidden`, `hidden lg:table-cell`) keep their `display`.
  "max-sm:[&_td:not([class*=hidden])]:block max-sm:[&_tbody_th:not([class*=hidden])]:block max-sm:[&_td]:p-0 max-sm:[&_td]:whitespace-normal",
  "max-sm:[&_[data-slot=table-actions]]:absolute max-sm:[&_[data-slot=table-actions]]:end-1.5 max-sm:[&_[data-slot=table-actions]]:top-1.5 max-sm:[&_[data-slot=table-actions]]:w-auto max-sm:[&_[data-slot=table-actions]]:bg-transparent",
].join(" ")

/**
 * A table in a keyboard-scrollable container (axe scrollable-region-focusable). Name it with
 * `aria-label` ("Members", "Audit events"): the table and its focusable scroll region both carry
 * the name, so neither is announced as an anonymous stop.
 */
export function Table({
  className,
  stacked = false,
  "aria-label": label,
  ...props
}: React.ComponentProps<"table"> & {
  /** Rows become blocks below 640 px instead of scrolling sideways. */
  readonly stacked?: boolean
}) {
  return (
    <div
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the scroll region must be reachable
      tabIndex={0}
      role={label === undefined ? undefined : "region"}
      aria-label={label}
      className="relative w-full overflow-x-auto rounded-md focus-visible:outline-2 focus-visible:outline-focus"
    >
      <table
        data-stacked={stacked || undefined}
        aria-label={label}
        className={cn("w-full caption-bottom text-base", stacked && stackedClass, className)}
        {...props}
      />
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

export function TableCell({
  className,
  label,
  showLabel = false,
  children,
  ...props
}: React.ComponentProps<"td"> & {
  /**
   * The column's name. In a stacked table, where the header row is gone, screen readers hear it
   * before the cell's content; elsewhere the header row names the cell and this stays silent.
   */
  readonly label?: string
  /**
   * Shows `label` on screen too in a stacked table, for values that mean nothing alone (a count,
   * a "—", a date).
   */
  readonly showLabel?: boolean
}) {
  return (
    <td className={cn("px-3 py-(--row-py) align-middle whitespace-nowrap", className)} {...props}>
      {label !== undefined && (
        <span
          className={
            showLabel
              ? "hidden text-fg-muted max-sm:in-data-stacked:inline"
              : "hidden max-sm:in-data-stacked:inline max-sm:in-data-stacked:sr-only"
          }
        >
          {label}:{" "}
        </span>
      )}
      {children}
    </td>
  )
}

/**
 * The last column, for a row's menu: it stays in view while the table scrolls sideways. Give the
 * header a `label` for screen readers.
 */
export function TableActionsHead({ label }: { readonly label: string }) {
  return (
    <TableHead className="sticky end-0 w-0 bg-elevated text-end shadow-[inset_1px_0_0_var(--hairline)]">
      <span className="sr-only">{label}</span>
    </TableHead>
  )
}

export function TableActionsCell({ className, ...props }: React.ComponentProps<"td">) {
  return (
    <TableCell
      data-slot="table-actions"
      className={cn(
        // A line at its start edge shows that columns scroll under it.
        "sticky end-0 w-0 bg-surface text-end shadow-[inset_1px_0_0_var(--hairline)] max-sm:shadow-none",
        className,
      )}
      {...props}
    />
  )
}
